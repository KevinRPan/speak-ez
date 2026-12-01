import assert from 'node:assert/strict';
import { afterEach, test } from 'node:test';
import { onRequestPost as sendLink } from './auth/send-link.js';
import { onRequestPost as passwordAuth } from './auth/password.js';
import { onRequestGet as authStatus } from './auth/status.js';
import { onRequest as authMiddleware } from './_middleware.js';
import { onRequestPost as syncPush } from './sync/push.js';

const originalFetch = globalThis.fetch;

afterEach(() => {
  globalThis.fetch = originalFetch;
});

function createMockDb() {
  const users = new Map();
  const tokens = new Map();
  const credentials = new Map();
  const attempts = [];
  const userData = new Map();
  const workoutHistory = new Map();

  return {
    users,
    tokens,
    credentials,
    attempts,
    userData,
    workoutHistory,
    prepare(sql) {
      const normalized = sql.replace(/\s+/g, ' ').trim();
      return {
        bind(...args) {
          return {
            async first() {
              if (normalized.startsWith('SELECT COUNT(*) as cnt FROM auth_tokens')) {
                const [email] = args;
                const matchingUsers = [...users.values()].filter(u => u.email === email).map(u => u.id);
                let cnt = 0;
                for (const tok of tokens.values()) {
                  if (matchingUsers.includes(tok.user_id) && tok.type === 'magic_link') {
                    cnt += 1;
                  }
                }
                return { cnt };
              }
              if (normalized.startsWith('SELECT COUNT(*) as cnt FROM auth_attempts')) {
                const [email] = args;
                return { cnt: attempts.filter(a => a.email === email).length };
              }
              if (
                normalized.startsWith('SELECT id, email FROM users WHERE email = ?') ||
                normalized.startsWith('SELECT id, email, name FROM users WHERE email = ?')
              ) {
                const [email] = args;
                return [...users.values()].find(u => u.email === email) || null;
              }
              if (normalized.startsWith('SELECT user_id, password_hash, password_salt, iterations FROM user_credentials')) {
                const [userId] = args;
                return credentials.get(userId) || null;
              }
              if (normalized.startsWith('SELECT * FROM user_data WHERE user_id = ?')) {
                const [userId] = args;
                return userData.get(userId) || null;
              }
              return null;
            },
            async run() {
              if (normalized.startsWith('INSERT INTO users')) {
                const [id, email] = args;
                users.set(id, { id, email, name: '' });
                return { success: true };
              }
              if (normalized.startsWith('INSERT INTO user_credentials')) {
                const [user_id, password_hash, password_salt, iterations] = args;
                credentials.set(user_id, { user_id, password_hash, password_salt, iterations });
                return { success: true };
              }
              if (normalized.startsWith('INSERT INTO auth_attempts')) {
                const [email, ip] = args;
                attempts.push({ email, ip });
                return { success: true };
              }
              if (normalized.startsWith('DELETE FROM auth_attempts WHERE email = ?')) {
                const [email] = args;
                for (let i = attempts.length - 1; i >= 0; i--) {
                  if (attempts[i].email === email) attempts.splice(i, 1);
                }
                return { success: true };
              }
              if (normalized.startsWith('INSERT INTO auth_tokens')) {
                const [token, user_id, type, expires_at] = args;
                tokens.set(token, {
                  token,
                  user_id,
                  type,
                  expires_at,
                  created_at: new Date().toISOString().replace('T', ' ').slice(0, 19),
                });
                return { success: true };
              }
              if (normalized.startsWith('DELETE FROM auth_tokens WHERE token = ?')) {
                const [token] = args;
                tokens.delete(token);
                return { success: true };
              }
              if (normalized.startsWith('INSERT INTO user_data')) {
                const [user_id, profile, settings, personal_records, custom_workouts, updated_at] = args;
                userData.set(user_id, {
                  user_id,
                  profile,
                  settings,
                  personal_records,
                  custom_workouts,
                  updated_at,
                });
                return { success: true };
              }
              if (normalized.startsWith('INSERT OR IGNORE INTO workout_history')) {
                const [id, user_id, data, completed_at] = args;
                if (!workoutHistory.has(id)) {
                  workoutHistory.set(id, { id, user_id, data, completed_at });
                }
                return { success: true };
              }
              return { success: true };
            },
          };
        },
        async run() {
          return { success: true };
        },
      };
    },
  };
}

test('password auth creates PBKDF2 credential in D1 (even for pre-existing magic-link user), sets HttpOnly cookie, and verifies signin', async () => {
  const db = createMockDb();
  // Simulate pre-existing users row from an earlier magic-link attempt
  db.users.set('u-existing-kevin', { id: 'u-existing-kevin', email: 'kevipan@gmail.com', name: 'Kevin' });

  // 1. Attempting signin before setting password returns 404 NO_PASSWORD_SET
  const noPwRes = await passwordAuth({
    request: new Request('https://speak-ez.pages.dev/api/auth/password', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ email: 'kevipan@gmail.com', password: 'correct-horse-battery', mode: 'signin' }),
    }),
    env: { DB: db },
  });
  assert.equal(noPwRes.status, 404);
  const noPwBody = await noPwRes.json();
  assert.equal(noPwBody.code, 'NO_PASSWORD_SET');

  // 2. Setting password via signup attaches PBKDF2 hash to the existing user_id and sets Secure HttpOnly session cookie
  const signupRes = await passwordAuth({
    request: new Request('https://speak-ez.pages.dev/api/auth/password', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ email: 'Kevipan@gmail.com', password: 'correct-horse-battery', mode: 'signup' }),
    }),
    env: { DB: db },
  });
  assert.equal(signupRes.status, 200);
  const signupBody = await signupRes.json();
  assert.equal(signupBody.ok, true);
  assert.equal(signupBody.user.id, 'u-existing-kevin');
  assert.match(signupRes.headers.get('Set-Cookie') || '', /^session=[0-9a-f]{64};.*HttpOnly;.*Secure/);
  assert.equal(db.credentials.has('u-existing-kevin'), true);

  // 3. Wrong password returns 401 and records failed attempt
  const badRes = await passwordAuth({
    request: new Request('https://speak-ez.pages.dev/api/auth/password', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ email: 'kevipan@gmail.com', password: 'wrong-password-123', mode: 'signin' }),
    }),
    env: { DB: db },
  });
  assert.equal(badRes.status, 401);
  assert.equal(db.attempts.length, 1);

  // 4. Duplicate signup with wrong password returns 409 ALREADY_EXISTS
  const dupRes = await passwordAuth({
    request: new Request('https://speak-ez.pages.dev/api/auth/password', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ email: 'kevipan@gmail.com', password: 'another-wrong-password', mode: 'signup' }),
    }),
    env: { DB: db },
  });
  assert.equal(dupRes.status, 409);

  // 5. Correct password signin succeeds and clears failed attempts
  const okRes = await passwordAuth({
    request: new Request('https://speak-ez.pages.dev/api/auth/password', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ email: 'kevipan@gmail.com', password: 'correct-horse-battery', mode: 'signin' }),
    }),
    env: { DB: db },
  });
  assert.equal(okRes.status, 200);
  assert.equal(db.attempts.length, 0);
});

test('send-link delivers magic link via Resend using login@kpan.dev with plain-text + orange HTML', async () => {
  const db = createMockDb();
  const calls = [];
  globalThis.fetch = async (url, init) => {
    calls.push({ url: String(url), headers: init.headers, body: JSON.parse(init.body) });
    return new Response(JSON.stringify({ id: 're_123' }), {
      status: 200,
      headers: { 'Content-Type': 'application/json' },
    });
  };

  const res = await sendLink({
    request: new Request('https://speak-ez.pages.dev/api/auth/send-link', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ email: 'Kevipan@gmail.com' }),
    }),
    env: { DB: db, RESEND_API_KEY: 're_test_key' },
  });

  assert.equal(res.status, 200);
  const body = await res.json();
  assert.equal(body.ok, true);
  assert.equal(body.provider, 'resend');
  assert.equal(calls.length, 1);
  assert.equal(calls[0].url, 'https://api.resend.com/emails');
  assert.equal(calls[0].headers.Authorization, 'Bearer re_test_key');
  assert.equal(calls[0].body.from, 'Speak-EZ <login@kpan.dev>');
  assert.deepEqual(calls[0].body.to, ['kevipan@gmail.com']);
  assert.match(calls[0].body.text, /https:\/\/speak-ez\.pages\.dev\/api\/auth\/verify\?token=/);
  assert.match(calls[0].body.html, /#ff6b2c/);
  assert.doesNotMatch(calls[0].body.html, /#7c5cfc/i);
  assert.equal(db.tokens.size, 1);
});

test('send-link retries via Resend onboarding@resend.dev sandbox when custom sender is rejected with 403', async () => {
  const db = createMockDb();
  const calls = [];
  globalThis.fetch = async (url, init) => {
    calls.push({ url: String(url), body: JSON.parse(init.body) });
    if (calls.length === 1) {
      return new Response(JSON.stringify({ message: 'Domain is not verified' }), {
        status: 403,
        headers: { 'Content-Type': 'application/json' },
      });
    }
    return new Response(JSON.stringify({ id: 're_sandbox_456' }), {
      status: 200,
      headers: { 'Content-Type': 'application/json' },
    });
  };

  const res = await sendLink({
    request: new Request('https://speak-ez.pages.dev/api/auth/send-link', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ email: 'kevipan@gmail.com' }),
    }),
    env: { DB: db, RESEND_API_KEY: 're_test_key' },
  });

  assert.equal(res.status, 200);
  assert.equal(calls.length, 2);
  assert.equal(calls[0].body.from, 'Speak-EZ <login@kpan.dev>');
  assert.equal(calls[1].body.from, 'Speak-EZ <onboarding@resend.dev>');
  assert.equal(db.tokens.size, 1);
});

test('send-link rolls back auth_tokens row when email delivery fails so retries never hit rate limit', async () => {
  const db = createMockDb();
  globalThis.fetch = async () => new Response('Unauthorized', { status: 401 });

  for (let i = 0; i < 4; i++) {
    const res = await sendLink({
      request: new Request('https://speak-ez.pages.dev/api/auth/send-link', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ email: 'kevipan@gmail.com' }),
      }),
      env: { DB: db, BREVO_API_KEY: 'dead_brevo_key' },
    });
    assert.equal(res.status, 502);
    const data = await res.json();
    assert.match(data.error, /RESEND_API_KEY/);
  }
  assert.equal(db.tokens.size, 0);
});

test('auth status and password endpoints are publicly accessible through middleware without exposing secrets', async () => {
  const res = await authMiddleware({
    request: new Request('https://speak-ez.pages.dev/api/auth/status'),
    env: { RESEND_API_KEY: 're_super_secret', BREVO_API_KEY: '' },
    data: {},
    next: () => authStatus({ env: { RESEND_API_KEY: 're_super_secret', BREVO_API_KEY: '' } }),
  });

  assert.equal(res.status, 200);
  const raw = await res.text();
  assert.doesNotMatch(raw, /re_super_secret/);
  const parsed = JSON.parse(raw);
  assert.equal(parsed.passwordAuthEnabled, true);
  assert.equal(parsed.resendConfigured, true);
  assert.equal(parsed.brevoConfigured, false);
  assert.equal(parsed.activeProvider, 'resend');

  // Ensure /api/auth/password is public in _middleware.js
  let pwReachedNext = false;
  const pwRes = await authMiddleware({
    request: new Request('https://speak-ez.pages.dev/api/auth/password', { method: 'POST' }),
    env: {},
    data: {},
    next: async () => {
      pwReachedNext = true;
      return new Response(JSON.stringify({ ok: true }), { status: 200 });
    },
  });
  assert.equal(pwReachedNext, true);
  assert.equal(pwRes.status, 200);
});

test('sync push preserves higher server/client XP across SQLite space timestamps and ISO timestamps', async () => {
  const db = createMockDb();
  db.userData.set('u-1', {
    user_id: 'u-1',
    profile: JSON.stringify({ xp: 900, streak: 8, lastPracticeDate: '2026-12-01T01:00:00.000Z' }),
    settings: JSON.stringify({ restDuration: 30 }),
    personal_records: JSON.stringify({}),
    custom_workouts: JSON.stringify([]),
    updated_at: '2026-12-01 02:30:00',
  });

  const res = await syncPush({
    request: new Request('https://speak-ez.pages.dev/api/sync/push', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({
        profile: { xp: 150, streak: 2, lastPracticeDate: '2026-11-20T01:00:00.000Z' },
        settings: { restDuration: 45 },
        history: [],
        personalRecords: {},
        customWorkouts: [],
        updatedAt: '2026-12-01T02:00:00.000Z',
      }),
    }),
    env: { DB: db },
    data: { user: { id: 'u-1', email: 'kevipan@gmail.com' } },
  });

  assert.equal(res.status, 200);
  const body = await res.json();
  assert.equal(body.merged.profile.xp, 900);
  assert.equal(body.merged.profile.streak, 8);
  assert.equal(body.merged.settings.restDuration, 30);
});
