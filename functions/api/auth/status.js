/**
 * GET /api/auth/status
 * Safe public diagnostic endpoint reporting which email providers are configured
 * (booleans only — never exposes secret values).
 */

const corsHeaders = {
  'Access-Control-Allow-Origin': '*',
  'Access-Control-Allow-Methods': 'GET, OPTIONS',
  'Access-Control-Allow-Headers': 'Content-Type',
};

export async function onRequestGet(context) {
  const { env } = context;
  const resendConfigured = Boolean(String(env?.RESEND_API_KEY || '').trim());
  const brevoConfigured = Boolean(String(env?.BREVO_API_KEY || '').trim());
  const customFromConfigured = Boolean(String(env?.EMAIL_FROM || '').trim());

  return new Response(
    JSON.stringify({
      ok: true,
      passwordAuthEnabled: true,
      resendConfigured,
      brevoConfigured,
      customFromConfigured,
      activeProvider: resendConfigured ? 'resend' : (brevoConfigured ? 'brevo' : 'none'),
    }),
    {
      status: 200,
      headers: { 'Content-Type': 'application/json', ...corsHeaders },
    }
  );
}

export async function onRequestOptions() {
  return new Response(null, { headers: corsHeaders });
}
