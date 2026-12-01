/**
 * Auth state management
 * Checks session with server, exposes login/logout helpers.
 * Caches auth user in localStorage so profile renders correctly on load.
 */

const AUTH_CACHE_KEY = 'speakez_auth_user';

let _currentUser = null;
let _checked = false;

// Initialize from localStorage so getAuthUser() returns immediately on load
export function syncAuthFromStorage() {
  try {
    const cached = localStorage.getItem(AUTH_CACHE_KEY);
    _currentUser = cached ? JSON.parse(cached) : null;
  } catch {
    _currentUser = null;
  }
  return _currentUser;
}

syncAuthFromStorage();

/** Check if there's a valid session cookie. Non-blocking, caches result. */
export async function checkSession() {
  if (_checked) return _currentUser;
  const prev = _currentUser;
  try {
    const res = await fetch('/api/auth/session', { credentials: 'same-origin' });
    if (res.ok) {
      const data = await res.json();
      _currentUser = data.user;
      localStorage.setItem(AUTH_CACHE_KEY, JSON.stringify(data.user));
    } else {
      _currentUser = null;
      localStorage.removeItem(AUTH_CACHE_KEY);
    }
  } catch {
    // Network error — keep cached state, don't wipe it
  }
  _checked = true;

  // Notify listeners if auth state changed (e.g. session expired)
  const changed = !!prev !== !!_currentUser;
  if (changed) _notifyListeners();

  return _currentUser;
}

/** Send magic link to email */
export async function sendMagicLink(email) {
  const res = await fetch('/api/auth/send-link', {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ email }),
  });
  let data = {};
  try {
    data = await res.json();
  } catch {
    // Non-JSON response (e.g. static dev server without Pages Functions)
  }
  if (!res.ok) {
    const fallback = res.status === 404
      ? 'Cloud sign-in is unavailable offline. You can continue offline on this device.'
      : 'Failed to send link';
    throw new Error(data.error || fallback);
  }
  return data;
}

/** Sign in or register directly with email + password via Cloudflare D1 */
export async function authenticateWithPassword(email, password, mode = 'signin') {
  const res = await fetch('/api/auth/password', {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    credentials: 'same-origin',
    body: JSON.stringify({ email, password, mode }),
  });
  let data = {};
  try {
    data = await res.json();
  } catch {
    // Non-JSON response (e.g. static dev server without Pages Functions)
  }
  if (!res.ok) {
    const fallback = res.status === 404 && !data.code
      ? 'Cloud sign-in is unavailable offline. You can continue offline on this device.'
      : 'Sign-in failed';
    const err = new Error(data.error || fallback);
    if (data.code) err.code = data.code;
    throw err;
  }
  if (data.user) {
    _currentUser = data.user;
    _checked = true;
    try {
      localStorage.setItem(AUTH_CACHE_KEY, JSON.stringify(data.user));
    } catch { /* ignore */ }
    _notifyListeners();
  }
  return data;
}

/** Log out — clear server session and local state */
export async function logout() {
  try {
    await fetch('/api/auth/logout', {
      method: 'POST',
      credentials: 'same-origin',
    });
  } catch {
    // Network error is fine — cookie will expire
  }
  _currentUser = null;
  _checked = false;
  try {
    localStorage.removeItem(AUTH_CACHE_KEY);
  } catch { /* ignore */ }
}

/** Get cached user (null if not signed in or not yet checked) */
export function getAuthUser() {
  return _currentUser;
}

/** Whether we've completed the session check */
export function isSessionChecked() {
  return _checked;
}

export function isAuthenticated() {
  return !!_currentUser;
}

/** Reset check state so next checkSession() hits the server */
export function resetAuthState() {
  _currentUser = null;
  _checked = false;
}

/** Listeners notified when auth state changes after background session check */
const _listeners = new Set();

export function onAuthChange(fn) {
  _listeners.add(fn);
  return () => _listeners.delete(fn);
}

function _notifyListeners() {
  for (const fn of _listeners) fn(_currentUser);
}
