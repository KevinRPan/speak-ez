/**
 * POST /api/auth/send-link
 * Accept email, find-or-create user, send magic link via Resend (with Brevo fallback).
 * Rate limited: max 6 delivered requests per email per hour.
 */

const corsHeaders = {
  'Access-Control-Allow-Origin': '*',
  'Access-Control-Allow-Methods': 'POST, OPTIONS',
  'Access-Control-Allow-Headers': 'Content-Type',
};

const DEFAULT_FROM = 'Speak-EZ <login@kpan.dev>';
const RESEND_SANDBOX_FROM = 'Speak-EZ <onboarding@resend.dev>';
const MAX_LINKS_PER_HOUR = 6;

function resolveFromAddress(env) {
  const configured = String(env?.EMAIL_FROM || '').trim();
  if (configured.includes('@') && configured.includes('.')) return configured;
  return DEFAULT_FROM;
}

function parseSender(fromStr) {
  const match = String(fromStr || '').match(/^(.*?)<([^>]+)>\s*$/);
  if (match) {
    return {
      name: match[1].trim().replace(/^["']|["']$/g, '') || 'Speak-EZ',
      email: match[2].trim(),
    };
  }
  return { name: 'Speak-EZ', email: String(fromStr || '').trim() || 'login@kpan.dev' };
}

function buildMagicLinkEmail(verifyUrl) {
  const text = [
    'Sign in to Speak-EZ:',
    verifyUrl,
    '',
    'This one-tap sign-in link expires in 15 minutes.',
    "If you didn't request this email, you can safely ignore it.",
  ].join('\n');

  const html = `<!DOCTYPE html>
<html>
  <body style="margin:0;padding:0;background:#0d0e11;color:#f3f4f6;">
    <div style="font-family:-apple-system,BlinkMacSystemFont,'Segoe UI',Roboto,sans-serif;max-width:440px;margin:0 auto;padding:36px 24px;">
      <div style="font-size:20px;font-weight:800;letter-spacing:-0.02em;color:#ffffff;margin-bottom:20px;">
        Speak<span style="color:#ff6b2c;">-EZ</span>
      </div>
      <h1 style="font-size:22px;font-weight:700;color:#ffffff;margin:0 0 12px;">Sign in to sync your workouts</h1>
      <p style="font-size:15px;line-height:1.55;color:#b8bec9;margin:0 0 24px;">
        Tap the button below to sign in on this device. This link expires in 15 minutes.
      </p>
      <a href="${verifyUrl}" style="display:inline-block;background:#ff6b2c;color:#ffffff;padding:13px 24px;border-radius:10px;text-decoration:none;font-weight:700;font-size:15px;">
        Sign in to Speak-EZ
      </a>
      <p style="font-size:12px;line-height:1.5;color:#8b93a1;margin:24px 0 0;word-break:break-all;">
        Or copy and paste this URL into your browser:<br />
        <a href="${verifyUrl}" style="color:#ff8a57;text-decoration:underline;">${verifyUrl}</a>
      </p>
      <p style="font-size:12px;line-height:1.5;color:#68707d;margin:20px 0 0;">
        If you didn't request this, you can safely ignore this email.
      </p>
    </div>
  </body>
</html>`;

  return { text, html };
}

async function postResendEmail(apiKey, payload) {
  const resp = await fetch('https://api.resend.com/emails', {
    method: 'POST',
    headers: {
      'Authorization': `Bearer ${apiKey}`,
      'Content-Type': 'application/json',
    },
    body: JSON.stringify(payload),
  });
  const raw = await resp.text();
  let parsed = null;
  try {
    parsed = JSON.parse(raw);
  } catch {
    // Non-JSON upstream error
  }
  if (resp.ok && (!parsed || parsed.id || parsed.ok !== false)) {
    return { ok: true, id: parsed?.id || null };
  }
  const message = parsed?.message || parsed?.error || raw || resp.statusText || 'Unknown error';
  return { ok: false, status: resp.status, error: `Resend (${resp.status}): ${message}` };
}

async function sendViaResend(apiKey, { from, to, subject, text, html }) {
  const payloadFor = (sender) => ({
    from: sender,
    to: [to],
    subject,
    text,
    html,
  });

  const primary = await postResendEmail(apiKey, payloadFor(from));
  if (primary.ok) {
    return { ok: true, provider: 'resend', from };
  }

  const senderRejected = primary.status === 403 || primary.status === 422;
  if (senderRejected && from !== RESEND_SANDBOX_FROM) {
    console.warn(`[Auth Email] ${primary.error} — retrying via ${RESEND_SANDBOX_FROM}`);
    const retry = await postResendEmail(apiKey, payloadFor(RESEND_SANDBOX_FROM));
    if (retry.ok) {
      return { ok: true, provider: 'resend', from: RESEND_SANDBOX_FROM };
    }
    return { ok: false, error: `${primary.error}; sandbox retry: ${retry.error}` };
  }

  return { ok: false, error: primary.error };
}

async function sendViaBrevo(apiKey, { from, to, subject, text, html }) {
  const sender = parseSender(from);
  const resp = await fetch('https://api.brevo.com/v3/smtp/email', {
    method: 'POST',
    headers: {
      'api-key': apiKey,
      'Content-Type': 'application/json',
    },
    body: JSON.stringify({
      sender,
      to: [{ email: to }],
      subject,
      textContent: text,
      htmlContent: html,
    }),
  });

  if (resp.ok) {
    return { ok: true, provider: 'brevo', from: `${sender.name} <${sender.email}>` };
  }

  const raw = await resp.text();
  return { ok: false, status: resp.status, error: `Brevo (${resp.status}): ${raw}` };
}

async function deliverMagicLinkEmail(env, { to, verifyUrl }) {
  const resendKey = String(env?.RESEND_API_KEY || '').trim();
  const brevoKey = String(env?.BREVO_API_KEY || '').trim();
  const from = resolveFromAddress(env);
  const { text, html } = buildMagicLinkEmail(verifyUrl);
  const subject = 'Sign in to Speak-EZ';

  if (!resendKey && !brevoKey) {
    return {
      ok: false,
      userMessage: 'Email sign-in is not configured yet (RESEND_API_KEY missing). Continue offline or add RESEND_API_KEY.',
    };
  }

  let resendFailure = null;
  if (resendKey) {
    try {
      const res = await sendViaResend(resendKey, { from, to, subject, text, html });
      if (res.ok) return res;
      resendFailure = res.error;
      console.error('Resend error:', res.error);
    } catch (err) {
      resendFailure = err?.message || 'Resend network error';
      console.error('Resend exception:', err);
    }
  }

  if (brevoKey) {
    try {
      const brevoFrom = env?.EMAIL_FROM ? from : 'Speak-EZ <speakez-login@kpan.dev>';
      const res = await sendViaBrevo(brevoKey, { from: brevoFrom, to, subject, text, html });
      if (res.ok) return res;
      console.error('Brevo error:', res.error);
    } catch (err) {
      console.error('Brevo exception:', err);
    }
  }

  if (!resendKey && brevoKey) {
    return {
      ok: false,
      userMessage: 'Email delivery failed (legacy Brevo key rejected the send; set RESEND_API_KEY in Cloudflare Pages).',
    };
  }

  return {
    ok: false,
    userMessage: resendFailure?.includes('403') || resendFailure?.includes('422')
      ? 'Resend could not deliver to this address yet (verify kpan.dev in Resend or use the account owner email).'
      : 'Failed to send sign-in email. Please try again or continue offline on this device.',
  };
}

export async function onRequestPost(context) {
  const { request, env } = context;

  try {
    const { email } = await request.json();
    if (!email || !/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(email)) {
      return json({ error: 'Invalid email' }, 400);
    }

    const normalizedEmail = email.toLowerCase().trim();

    // Rate limit: max 6 delivered magic links per email per hour
    const oneHourAgo = new Date(Date.now() - 60 * 60 * 1000).toISOString();
    const recentCount = await env.DB.prepare(
      `SELECT COUNT(*) as cnt FROM auth_tokens
       WHERE user_id IN (SELECT id FROM users WHERE email = ?)
       AND type = 'magic_link' AND datetime(created_at) > datetime(?)`
    ).bind(normalizedEmail, oneHourAgo).first();

    if ((recentCount?.cnt || 0) >= MAX_LINKS_PER_HOUR) {
      return json({ error: 'Too many requests. Try again in a bit.' }, 429);
    }

    // Find or create user
    let user = await env.DB.prepare(
      'SELECT id, email FROM users WHERE email = ?'
    ).bind(normalizedEmail).first();

    if (!user) {
      const userId = crypto.randomUUID();
      await env.DB.prepare(
        'INSERT INTO users (id, email) VALUES (?, ?)'
      ).bind(userId, normalizedEmail).run();
      user = { id: userId, email: normalizedEmail };
    }

    // Generate magic link token (64 hex chars, 15min expiry)
    const tokenBytes = new Uint8Array(32);
    crypto.getRandomValues(tokenBytes);
    const token = Array.from(tokenBytes, b => b.toString(16).padStart(2, '0')).join('');
    const expiresAt = new Date(Date.now() + 15 * 60 * 1000).toISOString();

    await env.DB.prepare(
      'INSERT INTO auth_tokens (token, user_id, type, expires_at) VALUES (?, ?, ?, ?)'
    ).bind(token, user.id, 'magic_link', expiresAt).run();

    // Build verify URL
    const origin = new URL(request.url).origin;
    const verifyUrl = `${origin}/api/auth/verify?token=${token}`;

    const delivery = await deliverMagicLinkEmail(env, { to: normalizedEmail, verifyUrl });
    if (!delivery.ok) {
      // Roll back unused token so failed email sends never consume rate-limit quota
      try {
        await env.DB.prepare('DELETE FROM auth_tokens WHERE token = ?').bind(token).run();
      } catch (cleanupErr) {
        console.warn('Failed to roll back unused magic_link token:', cleanupErr);
      }
      return json({ error: delivery.userMessage || 'Failed to send email' }, 502);
    }

    return json({ ok: true, provider: delivery.provider });
  } catch (err) {
    console.error('send-link error:', err);
    return json({ error: 'Server error' }, 500);
  }
}

export async function onRequestOptions() {
  return new Response(null, { headers: corsHeaders });
}

function json(data, status = 200) {
  return new Response(JSON.stringify(data), {
    status,
    headers: { 'Content-Type': 'application/json', ...corsHeaders },
  });
}
