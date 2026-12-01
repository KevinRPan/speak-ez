/**
 * POST /api/auth/password
 * Native Cloudflare D1 + Web Crypto PBKDF2-SHA256 email/password authentication.
 * Zero external email or OAuth provider dependencies required.
 *
 * Body: { email: string, password: string, mode?: 'signin' | 'signup' }
 */

const corsHeaders = {
  'Access-Control-Allow-Origin': '*',
  'Access-Control-Allow-Methods': 'POST, OPTIONS',
  'Access-Control-Allow-Headers': 'Content-Type',
};

const EMAIL_RE = /^[^\s@]+@[^\s@]+\.[^\s@]+$/;
const MIN_PASSWORD_LEN = 8;
const MAX_PASSWORD_LEN = 256;
// Cloudflare Workers Web Crypto supports up to 100,000 PBKDF2 iterations
const PBKDF2_ITERATIONS = 100_000;
const MAX_FAILED_ATTEMPTS = 10;
const SESSION_TTL_SECONDS = 30 * 24 * 60 * 60; // 30 days

let _tablesReady = false;

async function ensurePasswordTables(db) {
  if (_tablesReady) return;
  await db.prepare(`
    CREATE TABLE IF NOT EXISTS user_credentials (
      user_id TEXT PRIMARY KEY,
      password_hash TEXT NOT NULL,
      password_salt TEXT NOT NULL,
      iterations INTEGER NOT NULL DEFAULT 100000,
      created_at TEXT NOT NULL DEFAULT (datetime('now')),
      updated_at TEXT NOT NULL DEFAULT (datetime('now')),
      FOREIGN KEY (user_id) REFERENCES users(id)
    )
  `).run();
  await db.prepare(`
    CREATE TABLE IF NOT EXISTS auth_attempts (
      id INTEGER PRIMARY KEY AUTOINCREMENT,
      email TEXT NOT NULL,
      ip TEXT NOT NULL DEFAULT '',
      created_at TEXT NOT NULL DEFAULT (datetime('now'))
    )
  `).run();
  _tablesReady = true;
}

function bytesToHex(bytes) {
  return Array.from(bytes, b => b.toString(16).padStart(2, '0')).join('');
}

function hexToBytes(hex) {
  const clean = String(hex || '');
  const out = new Uint8Array(clean.length / 2);
  for (let i = 0; i < out.length; i++) {
    out[i] = parseInt(clean.slice(i * 2, i * 2 + 2), 16);
  }
  return out;
}

function timingSafeEqualHex(a, b) {
  const strA = String(a || '');
  const strB = String(b || '');
  if (!strA || strA.length !== strB.length) return false;
  let diff = 0;
  for (let i = 0; i < strA.length; i++) {
    diff |= strA.charCodeAt(i) ^ strB.charCodeAt(i);
  }
  return diff === 0;
}

export async function derivePasswordHash(password, saltBytes, iterations = PBKDF2_ITERATIONS) {
  const encoder = new TextEncoder();
  const keyMaterial = await crypto.subtle.importKey(
    'raw',
    encoder.encode(password),
    'PBKDF2',
    false,
    ['deriveBits']
  );
  const derivedBits = await crypto.subtle.deriveBits(
    {
      name: 'PBKDF2',
      hash: 'SHA-256',
      salt: saltBytes,
      iterations,
    },
    keyMaterial,
    256
  );
  return bytesToHex(new Uint8Array(derivedBits));
}

async function createSessionResponse(request, db, user, { created = false } = {}) {
  const sessionBytes = new Uint8Array(32);
  crypto.getRandomValues(sessionBytes);
  const sessionToken = bytesToHex(sessionBytes);
  const expiresAt = new Date(Date.now() + SESSION_TTL_SECONDS * 1000).toISOString();

  await db.prepare(
    'INSERT INTO auth_tokens (token, user_id, type, expires_at) VALUES (?, ?, ?, ?)'
  ).bind(sessionToken, user.id, 'session', expiresAt).run();

  const isSecure = new URL(request.url).protocol === 'https:';
  const cookieParts = [
    `session=${sessionToken}`,
    'Path=/',
    'HttpOnly',
    'SameSite=Lax',
    `Max-Age=${SESSION_TTL_SECONDS}`,
  ];
  if (isSecure) cookieParts.push('Secure');

  return new Response(
    JSON.stringify({
      ok: true,
      created,
      user: {
        id: user.id,
        email: user.email,
        name: user.name || '',
      },
    }),
    {
      status: 200,
      headers: {
        'Content-Type': 'application/json',
        'Set-Cookie': cookieParts.join('; '),
        ...corsHeaders,
      },
    }
  );
}

export async function onRequestPost(context) {
  const { request, env } = context;

  try {
    const body = await request.json();
    const rawEmail = String(body?.email || '').trim();
    const password = typeof body?.password === 'string' ? body.password : '';
    const mode = body?.mode === 'signup' ? 'signup' : 'signin';

    if (!rawEmail || !EMAIL_RE.test(rawEmail)) {
      return json({ error: 'Please enter a valid email address.' }, 400);
    }
    if (password.length < MIN_PASSWORD_LEN) {
      return json({ error: `Password must be at least ${MIN_PASSWORD_LEN} characters.` }, 400);
    }
    if (password.length > MAX_PASSWORD_LEN) {
      return json({ error: 'Password is too long.' }, 400);
    }

    const normalizedEmail = rawEmail.toLowerCase();
    const clientIp = request.headers.get('CF-Connecting-IP') || '';

    await ensurePasswordTables(env.DB);

    // Brute-force protection: max 10 failed attempts per email in the last 15 minutes
    const windowStart = new Date(Date.now() - 15 * 60 * 1000).toISOString();
    const attemptRow = await env.DB.prepare(
      `SELECT COUNT(*) as cnt FROM auth_attempts
       WHERE email = ? AND datetime(created_at) > datetime(?)`
    ).bind(normalizedEmail, windowStart).first();

    if ((attemptRow?.cnt || 0) >= MAX_FAILED_ATTEMPTS) {
      return json({ error: 'Too many failed attempts. Please try again in 15 minutes.' }, 429);
    }

    let user = await env.DB.prepare(
      'SELECT id, email, name FROM users WHERE email = ?'
    ).bind(normalizedEmail).first();

    const cred = user
      ? await env.DB.prepare(
          'SELECT user_id, password_hash, password_salt, iterations FROM user_credentials WHERE user_id = ?'
        ).bind(user.id).first()
      : null;

    if (mode === 'signup') {
      if (cred) {
        // Account already has a password: if they entered the matching password, sign them right in
        const candidateHash = await derivePasswordHash(
          password,
          hexToBytes(cred.password_salt),
          cred.iterations || PBKDF2_ITERATIONS
        );
        if (timingSafeEqualHex(candidateHash, cred.password_hash)) {
          await env.DB.prepare('DELETE FROM auth_attempts WHERE email = ?').bind(normalizedEmail).run();
          return createSessionResponse(request, env.DB, user, { created: false });
        }

        await env.DB.prepare(
          'INSERT INTO auth_attempts (email, ip) VALUES (?, ?)'
        ).bind(normalizedEmail, clientIp).run();
        return json(
          {
            error: 'An account with this email already has a password. Sign in instead.',
            code: 'ALREADY_EXISTS',
          },
          409
        );
      }

      if (!user) {
        const userId = crypto.randomUUID();
        await env.DB.prepare(
          'INSERT INTO users (id, email) VALUES (?, ?)'
        ).bind(userId, normalizedEmail).run();
        user = { id: userId, email: normalizedEmail, name: '' };
      }

      const saltBytes = new Uint8Array(16);
      crypto.getRandomValues(saltBytes);
      const saltHex = bytesToHex(saltBytes);
      const hashHex = await derivePasswordHash(password, saltBytes, PBKDF2_ITERATIONS);

      await env.DB.prepare(
        `INSERT INTO user_credentials (user_id, password_hash, password_salt, iterations)
         VALUES (?, ?, ?, ?)`
      ).bind(user.id, hashHex, saltHex, PBKDF2_ITERATIONS).run();

      await env.DB.prepare('DELETE FROM auth_attempts WHERE email = ?').bind(normalizedEmail).run();
      return createSessionResponse(request, env.DB, user, { created: true });
    }

    // mode === 'signin'
    if (!user || !cred) {
      return json(
        {
          error: 'No password set for this email yet — tap Create Account to set your password and sync.',
          code: 'NO_PASSWORD_SET',
        },
        404
      );
    }

    const candidateHash = await derivePasswordHash(
      password,
      hexToBytes(cred.password_salt),
      cred.iterations || PBKDF2_ITERATIONS
    );

    if (!timingSafeEqualHex(candidateHash, cred.password_hash)) {
      await env.DB.prepare(
        'INSERT INTO auth_attempts (email, ip) VALUES (?, ?)'
      ).bind(normalizedEmail, clientIp).run();
      return json({ error: 'Incorrect email or password.', code: 'INVALID_CREDENTIALS' }, 401);
    }

    await env.DB.prepare('DELETE FROM auth_attempts WHERE email = ?').bind(normalizedEmail).run();
    return createSessionResponse(request, env.DB, user, { created: false });
  } catch (err) {
    console.error('password auth error:', err);
    return json({ error: 'Server error during sign-in.' }, 500);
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
