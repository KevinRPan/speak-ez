import assert from 'node:assert/strict';
import { afterEach, test } from 'node:test';
import { onRequestPost as sendLink } from './auth/send-link.js';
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
  const userData = new Map();
  const workoutHistory = new Map();

  return {
    users,
    tokens,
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
              if (normalized.startsWith('SELECT id, email FROM users WHERE email = ?')) {
                const [email] = args;
                return [...users.values()].find(u => u.email === email) || null;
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
                users.set(id, { id, email });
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
      };
    },
  };
}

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
    // Must fail with 502 email error, NEVER 429 rate-limit lockout
    assert.equal(res.status, 502);
    const data = await res.json();
    assert.match(data.error, /RESEND_API_KEY/);
  }
  assert.equal(db.tokens.size, 0);
});

test('auth status endpoint reports boolean configuration without exposing secret values and passes middleware', async () => {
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
  assert.equal(parsed.resendConfigured, true);
  assert.equal(parsed.brevoConfigured, false);
  assert.equal(parsed.activeProvider, 'resend');

  // Also ensure /api/scenario-qa is public for offline/signed-out users
  let reachedNext = false;
  const qaRes = await authMiddleware({
    request: new Request('https://speak-ez.pages.dev/api/scenario-qa', { method: 'POST' }),
    env: {},
    data: {},
    next: async () => {
      reachedNext = true;
      return new Response(JSON.stringify({ ok: true }), { status: 200 });
    },
  });
  assert.equal(reachedNext, true);
  assert.equal(qaRes.status, 200);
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
