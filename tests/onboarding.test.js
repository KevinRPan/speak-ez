import { test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

import {
  ONBOARDING_SLIDES,
  ONBOARDING_STORAGE_KEY,
  isOnboardingComplete,
  markOnboardingComplete,
  clearOnboardingComplete,
  mapAuthCallbackError,
  resolveBootRoute,
  createOnboardingState,
  advanceOnboardingState,
  skipOnboardingToSignIn,
  stepSlideIndex,
} from '../js/utils/onboarding.js';

const __dirname = path.dirname(fileURLToPath(import.meta.url));

// ---------------------------------------------------------------------------
// Minimal zero-dependency DOM & Storage harness for Node integration testing
// ---------------------------------------------------------------------------

function createMockStorage() {
  const map = new Map();
  return {
    getItem(key) {
      return map.has(key) ? map.get(key) : null;
    },
    setItem(key, val) {
      map.set(key, String(val));
    },
    removeItem(key) {
      map.delete(key);
    },
    clear() {
      map.clear();
    },
  };
}

const VOID_TAGS = new Set(['input', 'br', 'hr', 'img', 'meta', 'link']);

function decodeEntities(str) {
  return String(str ?? '')
    .replace(/&lt;/g, '<')
    .replace(/&gt;/g, '>')
    .replace(/&quot;/g, '"')
    .replace(/&#39;/g, "'")
    .replace(/&amp;/g, '&');
}

class MockClassList {
  constructor(el) {
    this._el = el;
  }
  _set() {
    const raw = this._el.attributes.get('class') || '';
    return new Set(raw.split(/\s+/).filter(Boolean));
  }
  _save(set) {
    this._el.attributes.set('class', [...set].join(' '));
  }
  add(...names) {
    const s = this._set();
    for (const n of names) if (n) s.add(n);
    this._save(s);
  }
  remove(...names) {
    const s = this._set();
    for (const n of names) s.delete(n);
    this._save(s);
  }
  contains(name) {
    return this._set().has(name);
  }
  toggle(name, force) {
    const s = this._set();
    const shouldAdd = force !== undefined ? Boolean(force) : !s.has(name);
    if (shouldAdd) s.add(name);
    else s.delete(name);
    this._save(s);
    return shouldAdd;
  }
}

function toCamelCase(kebab) {
  return kebab.replace(/-([a-z])/g, (_, ch) => ch.toUpperCase());
}

class MockElement {
  constructor(tagName, ownerDocument) {
    this.tagName = tagName.toUpperCase();
    this.ownerDocument = ownerDocument;
    this.parentElement = null;
    this.children = [];
    this.attributes = new Map();
    this._text = '';
    this._rawInner = '';
    this.style = {
      display: '',
      setProperty(k, v) {
        this[k] = v;
      },
    };
    this.scrollTop = 0;
    this.scrollLeft = 0;
    this.clientWidth = 0;
    this.offsetLeft = 0;
    this.onclick = null;
    this.oninput = null;
    this._listeners = new Map();
    this.classList = new MockClassList(this);
    this._value = undefined;
  }

  get id() {
    return this.attributes.get('id') || '';
  }
  set id(val) {
    this.attributes.set('id', String(val));
  }

  get className() {
    return this.attributes.get('class') || '';
  }
  set className(val) {
    this.attributes.set('class', String(val));
  }

  get value() {
    if (this._value !== undefined) return this._value;
    return decodeEntities(this.attributes.get('value') || '');
  }
  set value(v) {
    this._value = String(v);
  }

  get disabled() {
    return this.attributes.has('disabled');
  }
  set disabled(v) {
    if (v) this.attributes.set('disabled', '');
    else this.attributes.delete('disabled');
  }

  get dataset() {
    const proxyTarget = {};
    for (const [k, v] of this.attributes.entries()) {
      if (k.startsWith('data-')) {
        proxyTarget[toCamelCase(k.slice(5))] = v;
      }
    }
    return proxyTarget;
  }

  setAttribute(name, val) {
    this.attributes.set(name, String(val));
  }
  getAttribute(name) {
    return this.attributes.has(name) ? this.attributes.get(name) : null;
  }
  removeAttribute(name) {
    this.attributes.delete(name);
  }
  hasAttribute(name) {
    return this.attributes.has(name);
  }

  appendChild(child) {
    child.parentElement = this;
    this.children.push(child);
    return child;
  }

  replaceWith(replacement) {
    if (!this.parentElement || !replacement) return;
    const idx = this.parentElement.children.indexOf(this);
    if (idx !== -1) {
      replacement.parentElement = this.parentElement;
      this.parentElement.children[idx] = replacement;
      this.parentElement = null;
    }
  }

  get firstElementChild() {
    return this.children[0] || null;
  }

  get textContent() {
    if (this.children.length === 0) return this._text;
    return this._text + this.children.map(c => c.textContent).join('');
  }
  set textContent(val) {
    this.children = [];
    this._text = String(val ?? '');
    this._rawInner = this._text;
  }

  get innerHTML() {
    return this._rawInner;
  }
  set innerHTML(html) {
    const str = String(html ?? '');
    this._rawInner = str;
    this._text = '';
    this.children = [];
    if (!str) return;
    parseHtmlInto(str, this, this.ownerDocument);
  }

  scrollTo(opts) {
    if (typeof opts === 'object' && opts !== null && typeof opts.left === 'number') {
      this.scrollLeft = opts.left;
    }
  }

  focus() {
    if (this.ownerDocument) this.ownerDocument.activeElement = this;
  }

  addEventListener(type, fn) {
    if (!this._listeners.has(type)) this._listeners.set(type, new Set());
    this._listeners.get(type).add(fn);
  }
  removeEventListener(type, fn) {
    this._listeners.get(type)?.delete(fn);
  }

  dispatchEvent(event) {
    const evt = {
      target: event.target || this,
      currentTarget: this,
      defaultPrevented: false,
      preventDefault() {
        this.defaultPrevented = true;
      },
      ...event,
    };
    let node = this;
    while (node) {
      evt.currentTarget = node;
      const set = node._listeners.get(evt.type);
      if (set) {
        for (const fn of [...set]) fn(evt);
      }
      if (evt.type === 'click' && typeof node.onclick === 'function') {
        node.onclick(evt);
      }
      if (evt.type === 'input' && typeof node.oninput === 'function') {
        node.oninput(evt);
      }
      if (evt.bubbles === false) break;
      node = node.parentElement;
    }
    return !evt.defaultPrevented;
  }

  click() {
    if (this.disabled) return;
    const notPrevented = this.dispatchEvent({ type: 'click', bubbles: true, target: this });
    if (
      notPrevented &&
      this.tagName === 'BUTTON' &&
      (this.getAttribute('type') || 'submit') === 'submit'
    ) {
      const form = this.closest('form');
      if (form) {
        form.dispatchEvent({ type: 'submit', bubbles: true, target: form });
      }
    }
  }

  matches(selector) {
    return matchesSelector(this, selector);
  }

  closest(selector) {
    let cur = this;
    while (cur) {
      if (matchesSelector(cur, selector)) return cur;
      cur = cur.parentElement;
    }
    return null;
  }

  querySelector(selector) {
    return this.querySelectorAll(selector)[0] || null;
  }

  querySelectorAll(selector) {
    const groups = selector.split(',').map(s => s.trim()).filter(Boolean);
    const out = [];
    const walk = (el) => {
      for (const child of el.children) {
        if (groups.some(sel => matchesSelector(child, sel))) {
          out.push(child);
        }
        walk(child);
      }
    };
    walk(this);
    return out;
  }
}

function matchesSimpleSelector(el, simple) {
  let rest = simple.trim();
  if (!rest) return false;

  // Tag at start
  const tagMatch = rest.match(/^[a-zA-Z0-9-]+/);
  if (tagMatch) {
    if (el.tagName !== tagMatch[0].toUpperCase()) return false;
    rest = rest.slice(tagMatch[0].length);
  }

  const tokenRe = /#([a-zA-Z0-9_-]+)|\.([a-zA-Z0-9_-]+)|\[([a-zA-Z0-9_-]+)(?:="([^"]*)")?\]/g;
  let m;
  let consumed = 0;
  while ((m = tokenRe.exec(rest)) !== null) {
    consumed += m[0].length;
    if (m[1]) {
      if (el.id !== m[1]) return false;
    } else if (m[2]) {
      if (!el.classList.contains(m[2])) return false;
    } else if (m[3]) {
      if (!el.hasAttribute(m[3])) return false;
      if (m[4] !== undefined && el.getAttribute(m[3]) !== m[4]) return false;
    }
  }
  return consumed === rest.length;
}

function matchesSelector(el, selector) {
  const parts = selector.trim().split(/\s+/);
  if (!matchesSimpleSelector(el, parts[parts.length - 1])) return false;
  let cur = el.parentElement;
  for (let i = parts.length - 2; i >= 0; i--) {
    while (cur && !matchesSimpleSelector(cur, parts[i])) {
      cur = cur.parentElement;
    }
    if (!cur) return false;
    cur = cur.parentElement;
  }
  return true;
}

function parseAttributes(attrStr, el) {
  const attrRe = /([a-zA-Z0-9_:-]+)(?:\s*=\s*(?:"([^"]*)"|'([^']*)'|([^\s>]+)))?/g;
  let m;
  while ((m = attrRe.exec(attrStr)) !== null) {
    const name = m[1];
    const val = m[2] ?? m[3] ?? m[4] ?? '';
    el.setAttribute(name, decodeEntities(val));
  }
}

function parseHtmlInto(html, rootEl, doc) {
  // Strip HTML comments
  const cleaned = html.replace(/<!--[\s\S]*?-->/g, '');
  const tagRe = /<\/?([a-zA-Z0-9-]+)([^>]*)>/g;
  const stack = [rootEl];
  let lastIdx = 0;
  let match;

  while ((match = tagRe.exec(cleaned)) !== null) {
    const textChunk = decodeEntities(cleaned.slice(lastIdx, match.index));
    if (textChunk.trim() || textChunk) {
      const top = stack[stack.length - 1];
      if (top.children.length === 0) {
        top._text += textChunk;
      } else {
        const span = new MockElement('#text', doc);
        span._text = textChunk;
        // Append text to last text accumulation via hidden text holder
        top.children[top.children.length - 1]._trailingText =
          (top.children[top.children.length - 1]._trailingText || '') + textChunk;
      }
    }
    lastIdx = tagRe.lastIndex;

    const full = match[0];
    const tag = match[1].toLowerCase();
    const attrPart = match[2] || '';
    const isClosing = full.startsWith('</');
    const isSelfClosing = full.endsWith('/>') || VOID_TAGS.has(tag);

    if (isClosing) {
      for (let i = stack.length - 1; i >= 1; i--) {
        if (stack[i].tagName === tag.toUpperCase()) {
          stack.length = i;
          break;
        }
      }
    } else {
      const el = new MockElement(tag, doc);
      parseAttributes(attrPart.replace(/\/\s*$/, ''), el);
      stack[stack.length - 1].appendChild(el);
      if (!isSelfClosing) {
        stack.push(el);
      }
    }
  }

  const tail = decodeEntities(cleaned.slice(lastIdx));
  if (tail) {
    stack[stack.length - 1]._text += tail;
  }
}

// Include trailing text in textContent
const origTextContentDescriptor = Object.getOwnPropertyDescriptor(MockElement.prototype, 'textContent');
Object.defineProperty(MockElement.prototype, 'textContent', {
  get() {
    const childText = this.children
      .map(c => c.textContent + (c._trailingText || ''))
      .join('');
    return this._text + childText;
  },
  set: origTextContentDescriptor.set,
});

function setupMockBrowser({ search = '', reducedMotion = false, fetchHandler = null } = {}) {
  const storage = createMockStorage();

  const doc = {
    readyState: 'complete',
    activeElement: null,
    _listeners: new Map(),
    documentElement: null,
    body: null,
    createElement(tag) {
      return new MockElement(tag, doc);
    },
    getElementById(id) {
      return doc.body.querySelector(`#${id}`);
    },
    querySelector(sel) {
      return doc.body.querySelector(sel);
    },
    querySelectorAll(sel) {
      return doc.body.querySelectorAll(sel);
    },
    addEventListener(type, fn) {
      if (!doc._listeners.has(type)) doc._listeners.set(type, new Set());
      doc._listeners.get(type).add(fn);
    },
    removeEventListener(type, fn) {
      doc._listeners.get(type)?.delete(fn);
    },
    dispatchKeydown(key, target = null) {
      const evt = {
        type: 'keydown',
        key,
        target: target || doc.body,
        defaultPrevented: false,
        preventDefault() {
          this.defaultPrevented = true;
        },
      };
      for (const fn of [...(doc._listeners.get('keydown') || [])]) {
        fn(evt);
      }
      return evt;
    },
  };

  doc.documentElement = new MockElement('html', doc);
  doc.body = new MockElement('body', doc);
  doc.body.innerHTML = `
    <div id="app">
      <div class="app-body">
        <header class="header">
          <div class="header-title">Speak-EZ</div>
          <div class="header-stats">
            <div class="header-stat"><span class="value" id="header-streak">0</span></div>
            <div class="header-stat"><span class="value" id="header-xp">0 XP</span></div>
            <div class="header-stat"><span class="value" id="header-level">LVL 1</span></div>
          </div>
        </header>
        <main class="screen-container"></main>
      </div>
      <nav class="bottom-nav" aria-label="Primary">
        <button class="nav-item active" data-tab="home">Home</button>
        <button class="nav-item" data-tab="tracks">Tracks</button>
        <button class="nav-item" data-tab="performance">Progress</button>
        <button class="nav-item" data-tab="scenarios">Scenarios</button>
        <button class="nav-item" data-tab="interview-setup">Interview</button>
        <button class="nav-item" data-tab="profile">Profile</button>
      </nav>
    </div>
  `;

  const locationState = {
    pathname: '/',
    search,
    hash: '',
  };

  const win = {
    location: locationState,
    innerHeight: 844,
    screen: { height: 844 },
    visualViewport: {
      height: 844,
      offsetTop: 0,
      addEventListener() {},
    },
    navigator: { userAgent: 'Mozilla/5.0', standalone: false, maxTouchPoints: 0 },
    history: {
      replaceState(_state, _title, url) {
        const qIdx = url.indexOf('?');
        locationState.pathname = qIdx === -1 ? url : url.slice(0, qIdx);
        locationState.search = qIdx === -1 ? '' : url.slice(qIdx);
      },
    },
    matchMedia(query) {
      if (query.includes('prefers-reduced-motion')) {
        return { matches: reducedMotion };
      }
      return { matches: false };
    },
    addEventListener() {},
  };

  const defaultFetch = async (url) => {
    if (String(url).startsWith('/api/auth/session')) {
      return { ok: false, status: 401, async json() { return { error: 'Not authenticated' }; } };
    }
    if (String(url).startsWith('/api/auth/logout')) {
      return { ok: true, status: 200, async json() { return { ok: true }; } };
    }
    if (String(url).startsWith('/api/sync/pull')) {
      return {
        ok: true,
        status: 200,
        async json() {
          return { profile: {}, settings: {}, personalRecords: {}, history: [], customWorkouts: [] };
        },
      };
    }
    return { ok: true, status: 200, async json() { return { ok: true }; } };
  };

  globalThis.localStorage = storage;
  globalThis.document = doc;
  globalThis.window = win;
  globalThis.matchMedia = win.matchMedia;
  globalThis.fetch = fetchHandler || defaultFetch;

  return { doc, win, storage };
}

// ---------------------------------------------------------------------------
// 1. Unit tests for onboarding routing & state transitions
// ---------------------------------------------------------------------------

test('cold-start user with no session and no onboarding flag routes to onboarding slides', () => {
  const route = resolveBootRoute({
    authParam: null,
    authenticated: false,
    onboardingDone: false,
  });
  assert.equal(route.screen, 'onboarding');
  assert.deepEqual(route.data, { step: 'slides', slideIndex: 0 });
  assert.equal(route.markDone, false);
});

test('active authenticated session auto-bypasses onboarding straight to home', () => {
  const route = resolveBootRoute({
    authParam: null,
    authenticated: true,
    onboardingDone: false,
  });
  assert.equal(route.screen, 'home');
  assert.equal(route.markDone, true);
});

test('magic-link ?auth=success callback auto-bypasses onboarding straight to home', () => {
  const route = resolveBootRoute({
    authParam: 'success',
    authenticated: false,
    onboardingDone: false,
  });
  assert.equal(route.screen, 'home');
  assert.equal(route.clearUrlAuth, true);
  assert.equal(route.markDone, true);
  assert.equal(route.forceFreshSessionCheck, true);
});

test('expired magic-link callback opens sign-in view with an actionable message', () => {
  const route = resolveBootRoute({
    authParam: 'expired',
    authenticated: false,
    onboardingDone: false,
  });
  assert.equal(route.screen, 'onboarding');
  assert.equal(route.data.step, 'auth');
  assert.equal(route.data.mode, 'signin');
  assert.match(route.data.authError, /expired/i);
  assert.equal(route.clearUrlAuth, true);
  assert.match(mapAuthCallbackError('already_used'), /already used/i);
});

test('onboarding persistence helpers read, mark, and clear completion flag', () => {
  const storage = createMockStorage();
  assert.equal(isOnboardingComplete(storage), false);
  markOnboardingComplete(storage);
  assert.equal(storage.getItem(ONBOARDING_STORAGE_KEY), '1');
  assert.equal(isOnboardingComplete(storage), true);
  clearOnboardingComplete(storage);
  assert.equal(isOnboardingComplete(storage), false);
});

test('state helpers step through all 4 slides then enter signup auth, while Skip jumps to signin', () => {
  assert.equal(ONBOARDING_SLIDES.length, 4);
  let state = createOnboardingState();
  assert.equal(state.step, 'slides');
  assert.equal(state.slideIndex, 0);

  // Keyboard step clamping
  assert.equal(stepSlideIndex(state, -1).slideIndex, 0);
  assert.equal(stepSlideIndex(state, 1).slideIndex, 1);

  // Primary Continue progression 0 -> 1 -> 2 -> 3 -> signup
  state = advanceOnboardingState(state);
  assert.equal(state.slideIndex, 1);
  state = advanceOnboardingState(state);
  assert.equal(state.slideIndex, 2);
  state = advanceOnboardingState(state);
  assert.equal(state.slideIndex, 3);
  state = advanceOnboardingState(state);
  assert.equal(state.step, 'auth');
  assert.equal(state.mode, 'signup');

  // Skip from any slide jumps straight to signin
  const skipped = skipOnboardingToSignIn(createOnboardingState({ slideIndex: 1 }));
  assert.equal(skipped.step, 'auth');
  assert.equal(skipped.mode, 'signin');
});

// ---------------------------------------------------------------------------
// 2. DOM & App Integration Tests
// ---------------------------------------------------------------------------

test('cold-start boot renders onboarding, hides nav chrome, and enforces single h1 + anti-trope CSS', async () => {
  const { doc } = setupMockBrowser();
  const { resetAuthState } = await import('../js/utils/auth.js');
  const { invalidateCache } = await import('../js/utils/storage-local.js');
  const { getCurrentScreen } = await import('../js/lib/router.js');
  const { init } = await import('../js/app.js');

  resetAuthState();
  invalidateCache();
  await init();

  assert.equal(getCurrentScreen(), 'onboarding');
  assert.equal(doc.body.classList.contains('chrome-hidden'), true);
  assert.equal(doc.querySelector('.header').style.display, 'none');
  assert.equal(doc.querySelector('.bottom-nav').style.display, 'none');

  const container = doc.querySelector('.screen-container');
  assert.equal(container.querySelectorAll('h1').length, 1);
  assert.equal(container.querySelectorAll('.onboarding-slide').length, 4);
  assert.ok(container.querySelector('#onboarding-continue-btn'));
  assert.ok(container.querySelector('#onboarding-skip-btn'));
  assert.ok(container.querySelector('#onboarding-carousel'));
  assert.ok(container.querySelector('#onboarding-dot-0').classList.contains('is-active'));
  // Offline escape hatch is ONLY on the auth step, not on slides
  assert.equal(container.querySelector('#onboarding-offline-btn'), null);

  // Verify onboarding CSS has zero purple/violet or gradient-text tropes
  const cssText = fs.readFileSync(path.join(__dirname, '..', 'css', 'styles.css'), 'utf8');
  const onboardingCss = cssText.slice(cssText.indexOf('/* === COLD-START ONBOARDING & AUTH === */'));
  assert.ok(onboardingCss.length > 500);
  assert.equal(/purple|violet|#7c5cfc|124,\s*92,\s*252/i.test(onboardingCss), false);
  assert.equal(/background-clip:\s*text/i.test(onboardingCss), false);
  assert.match(onboardingCss, /prefers-reduced-motion:\s*reduce/);
});

test('Continue CTA advances 0 -> 1 -> 2 -> 3 -> Create Account / Log In, and ArrowLeft/ArrowRight navigate slides', async () => {
  const { doc } = setupMockBrowser({ reducedMotion: true });
  const { renderOnboarding, cleanupOnboarding } = await import('../js/screens/onboarding.js');

  const container = doc.querySelector('.screen-container');
  renderOnboarding(container);

  // Keyboard ArrowRight / ArrowLeft
  doc.dispatchKeydown('ArrowRight');
  assert.equal(container.querySelector('#onboarding-dot-1').classList.contains('is-active'), true);
  assert.equal(container.querySelector('#onboarding-dot-1').getAttribute('aria-current'), 'step');

  doc.dispatchKeydown('ArrowLeft');
  assert.equal(container.querySelector('#onboarding-dot-0').classList.contains('is-active'), true);

  // Continue button advances 0 -> 1 -> 2 -> 3
  const continueBtn = container.querySelector('#onboarding-continue-btn');
  continueBtn.click();
  assert.equal(container.querySelector('#onboarding-dot-1').classList.contains('is-active'), true);
  continueBtn.click();
  assert.equal(container.querySelector('#onboarding-dot-2').classList.contains('is-active'), true);
  continueBtn.click();
  assert.equal(container.querySelector('#onboarding-dot-3').classList.contains('is-active'), true);

  // Final Continue click transitions to Create Account / Log In (mode = 'signup')
  continueBtn.click();
  assert.equal(container.querySelectorAll('h1').length, 1);
  assert.match(container.querySelector('#onboarding-auth-heading').textContent, /Create your account or log in/i);
  assert.ok(container.querySelector('#onboarding-email-input'));
  assert.ok(container.querySelector('#onboarding-submit-btn'));
  assert.ok(container.querySelector('#onboarding-offline-btn'));

  cleanupOnboarding();
});

test('Skip button jumps straight to Welcome Back sign-in view and supports both native password auth and magic-link toggle', async () => {
  const sentMagicLinks = [];
  const passwordCalls = [];
  const { doc } = setupMockBrowser({
    fetchHandler: async (url, opts) => {
      if (url === '/api/auth/send-link') {
        const body = JSON.parse(opts.body);
        sentMagicLinks.push(body.email);
        return { ok: true, status: 200, async json() { return { ok: true }; } };
      }
      if (url === '/api/auth/password') {
        const body = JSON.parse(opts.body);
        passwordCalls.push(body);
        if (body.mode === 'signin') {
          return {
            ok: false,
            status: 404,
            async json() {
              return { error: 'No password set for this email yet.', code: 'NO_PASSWORD_SET' };
            },
          };
        }
        return {
          ok: true,
          status: 200,
          async json() {
            return { ok: true, created: true, user: { id: 'u-pw-1', email: body.email, name: '' } };
          },
        };
      }
      if (String(url).startsWith('/api/sync/')) {
        return {
          ok: true,
          status: 200,
          async json() {
            return { ok: true, profile: {}, settings: {}, personalRecords: {}, history: [], customWorkouts: [] };
          },
        };
      }
      return { ok: false, status: 401, async json() { return {}; } };
    },
  });

  const { renderOnboarding, cleanupOnboarding } = await import('../js/screens/onboarding.js');
  const { getCurrentScreen } = await import('../js/lib/router.js');
  const { init } = await import('../js/app.js');
  const { resetAuthState, isAuthenticated } = await import('../js/utils/auth.js');
  const { invalidateCache } = await import('../js/utils/storage-local.js');

  resetAuthState();
  invalidateCache();
  await init();

  const container = doc.querySelector('.screen-container');

  // Advance once then click Skip
  container.querySelector('#onboarding-dot-2').click();
  assert.equal(container.querySelector('#onboarding-dot-2').classList.contains('is-active'), true);

  container.querySelector('#onboarding-skip-btn').click();
  assert.equal(container.querySelectorAll('h1').length, 1);
  assert.equal(container.querySelector('#onboarding-auth-heading').textContent.trim(), 'Welcome back');
  assert.match(
    container.querySelector('#onboarding-auth-subtitle').textContent,
    /Welcome back — sign in to sync your workouts & streaks/i
  );

  // Invalid email triggers client validation without network call
  const form = container.querySelector('#onboarding-auth-form');
  container.querySelector('#onboarding-email-input').value = 'not-an-email';
  form.dispatchEvent({ type: 'submit', bubbles: true, target: form });
  await new Promise(r => setTimeout(r, 0));
  assert.equal(passwordCalls.length, 0);
  assert.match(container.querySelector('#onboarding-auth-status').textContent, /valid email/i);

  // Short password triggers client validation without network call
  container.querySelector('#onboarding-email-input').value = 'speaker@example.com';
  container.querySelector('#onboarding-password-input').value = 'short';
  container.querySelector('#onboarding-auth-form').dispatchEvent({ type: 'submit', bubbles: true });
  await new Promise(r => setTimeout(r, 0));
  assert.equal(passwordCalls.length, 0);
  assert.match(container.querySelector('#onboarding-auth-status').textContent, /8 characters/i);

  // Switching to magic-link method sends magic link cleanly
  container.querySelector('#onboarding-method-toggle-btn').click();
  container.querySelector('#onboarding-email-input').value = 'speaker@example.com';
  container.querySelector('#onboarding-auth-form').dispatchEvent({ type: 'submit', bubbles: true });
  await new Promise(r => setTimeout(r, 10));
  assert.deepEqual(sentMagicLinks, ['speaker@example.com']);
  assert.match(container.querySelector('#onboarding-auth-heading').textContent, /Check your inbox for your magic link/i);

  // Re-open onboarding auth in password signin mode: NO_PASSWORD_SET flips cleanly to Create Account keeping inputs
  renderOnboarding(container, { step: 'auth', mode: 'signin' });
  container.querySelector('#onboarding-email-input').value = 'kevipan@gmail.com';
  container.querySelector('#onboarding-password-input').value = 'supersecret88';
  container.querySelector('#onboarding-auth-form').dispatchEvent({ type: 'submit', bubbles: true });
  await new Promise(r => setTimeout(r, 10));

  assert.equal(passwordCalls.length, 1);
  assert.equal(passwordCalls[0].mode, 'signin');
  assert.equal(container.querySelector('#onboarding-submit-btn').textContent.trim(), 'Create Account');
  assert.equal(container.querySelector('#onboarding-password-input').value, 'supersecret88');

  // Confirming Create Account sets password in D1, establishes session, and routes to Home
  container.querySelector('#onboarding-auth-form').dispatchEvent({ type: 'submit', bubbles: true });
  await new Promise(r => setTimeout(r, 15));

  assert.equal(passwordCalls.length, 2);
  assert.equal(passwordCalls[1].mode, 'signup');
  assert.equal(isAuthenticated(), true);
  assert.equal(getCurrentScreen(), 'home');

  cleanupOnboarding();
});

test('Continue offline on this device enters Home, reveals nav chrome, and persists across reloads', async () => {
  const { doc, storage } = setupMockBrowser();
  const { resetAuthState } = await import('../js/utils/auth.js');
  const { invalidateCache } = await import('../js/utils/storage-local.js');
  const { getCurrentScreen } = await import('../js/lib/router.js');
  const { init } = await import('../js/app.js');

  resetAuthState();
  invalidateCache();
  await init();
  assert.equal(getCurrentScreen(), 'onboarding');

  const container = doc.querySelector('.screen-container');
  container.querySelector('#onboarding-skip-btn').click();
  container.querySelector('#onboarding-offline-btn').click();

  assert.equal(getCurrentScreen(), 'home');
  assert.equal(storage.getItem(ONBOARDING_STORAGE_KEY), '1');
  assert.equal(doc.body.classList.contains('chrome-hidden'), false);
  assert.equal(doc.querySelector('.header').style.display, '');
  assert.equal(doc.querySelector('.bottom-nav').style.display, '');

  // Subsequent cold boot remembers offline choice and goes straight to home
  resetAuthState();
  await init();
  assert.equal(getCurrentScreen(), 'home');
});

test('magic-link ?auth=success callback and active server session bypass onboarding straight to Home, and sign-out returns cleanly to sign-in', async () => {
  let loggedOut = false;
  const { doc, win, storage } = setupMockBrowser({
    search: '?auth=success',
    fetchHandler: async (url) => {
      if (url === '/api/auth/session') {
        if (loggedOut) {
          return { ok: false, status: 401, async json() { return { error: 'Not authenticated' }; } };
        }
        return {
          ok: true,
          status: 200,
          async json() {
            return { user: { id: 'u-42', email: 'athlete@speakez.app', name: 'Alex' } };
          },
        };
      }
      if (String(url).startsWith('/api/sync/pull')) {
        return {
          ok: true,
          status: 200,
          async json() {
            return {
              updatedAt: '2099-01-01T00:00:00.000Z',
              profile: { xp: 450, streak: 7, lastPracticeDate: new Date().toISOString() },
              settings: {},
              personalRecords: {},
              history: [],
              customWorkouts: [],
            };
          },
        };
      }
      if (url === '/api/auth/logout') {
        loggedOut = true;
        return { ok: true, status: 200, async json() { return { ok: true }; } };
      }
      return { ok: true, status: 200, async json() { return { ok: true }; } };
    },
  });

  const { resetAuthState, isAuthenticated } = await import('../js/utils/auth.js');
  const { invalidateCache } = await import('../js/utils/storage-local.js');
  const { getCurrentScreen, navigateTo } = await import('../js/lib/router.js');
  const { init } = await import('../js/app.js');

  resetAuthState();
  invalidateCache();
  await init();

  // ?auth=success was stripped, user bypassed onboarding straight to Home with synced XP & visible chrome
  assert.equal(win.location.search, '');
  assert.equal(isAuthenticated(), true);
  assert.equal(getCurrentScreen(), 'home');
  assert.equal(doc.body.classList.contains('chrome-hidden'), false);
  assert.equal(doc.querySelector('.bottom-nav').style.display, '');
  assert.equal(doc.getElementById('header-xp').textContent, '450 XP');

  // Navigate to Profile and click Sign out -> resets session & onboarding flag and lands on Sign In
  navigateTo('profile');
  assert.equal(getCurrentScreen(), 'profile');
  const signOutBtn = doc.querySelector('#profile-sign-out-btn');
  assert.ok(signOutBtn);
  signOutBtn.click();
  await new Promise(r => setTimeout(r, 10));

  assert.equal(isAuthenticated(), false);
  assert.equal(storage.getItem('speakez_auth_user'), null);
  assert.equal(storage.getItem(ONBOARDING_STORAGE_KEY), null);
  assert.equal(getCurrentScreen(), 'onboarding');
  assert.equal(doc.body.classList.contains('chrome-hidden'), true);
  assert.equal(doc.querySelector('.bottom-nav').style.display, 'none');
  assert.equal(
    doc.querySelector('#onboarding-auth-heading').textContent.trim(),
    'Welcome back'
  );
});

test('cold device with an active HttpOnly session cookie auto-bypasses onboarding once /api/auth/session resolves', async () => {
  const { doc } = setupMockBrowser({
    fetchHandler: async (url) => {
      if (url === '/api/auth/session') {
        return {
          ok: true,
          status: 200,
          async json() {
            return { user: { id: 'u-99', email: 'returning@speakez.app', name: '' } };
          },
        };
      }
      if (String(url).startsWith('/api/sync/pull')) {
        return {
          ok: true,
          status: 200,
          async json() {
            return { profile: {}, settings: {}, personalRecords: {}, history: [], customWorkouts: [] };
          },
        };
      }
      return { ok: true, status: 200, async json() { return { ok: true }; } };
    },
  });

  const { resetAuthState, isAuthenticated } = await import('../js/utils/auth.js');
  const { invalidateCache } = await import('../js/utils/storage-local.js');
  const { getCurrentScreen } = await import('../js/lib/router.js');
  const { init } = await import('../js/app.js');

  resetAuthState();
  invalidateCache();
  await init();

  assert.equal(isAuthenticated(), true);
  assert.equal(getCurrentScreen(), 'home');
  assert.equal(doc.body.classList.contains('chrome-hidden'), false);
  assert.equal(doc.querySelector('.bottom-nav').style.display, '');
});

test('returning user with existing local workouts and XP auto-bypasses cold-start onboarding without losing progress', async () => {
  const { doc, storage } = setupMockBrowser();
  const existingData = {
    user: {
      name: 'Kevin',
      xp: 820,
      level: 4,
      streak: 6,
      lastPracticeDate: new Date().toISOString(),
      weeklyGoal: 4,
      createdAt: Date.now() - 86400000 * 10,
    },
    history: [
      {
        id: 'sess-existing-1',
        workoutName: 'Executive Readout',
        completedAt: new Date().toISOString(),
        totalDuration: 300,
        setsCompleted: 3,
        totalSets: 3,
      },
    ],
    personalRecords: { 'exec-readout': { directness: 9 } },
    customWorkouts: [],
    trackProgress: { 'exec-comm': { completedSteps: ['step-1'] } },
    practiceFocus: { courses: {}, pins: [] },
    settings: { restDuration: 30, soundEnabled: true },
  };
  storage.setItem('speakez', JSON.stringify(existingData));

  const { resetAuthState } = await import('../js/utils/auth.js');
  const { invalidateCache } = await import('../js/utils/storage-local.js');
  const { getHistory, getUser } = await import('../js/utils/storage.js');
  const { getCurrentScreen } = await import('../js/lib/router.js');
  const { init } = await import('../js/app.js');

  resetAuthState();
  invalidateCache();
  await init();

  assert.equal(getCurrentScreen(), 'home');
  assert.equal(storage.getItem(ONBOARDING_STORAGE_KEY), '1');
  assert.equal(doc.body.classList.contains('chrome-hidden'), false);
  assert.equal(doc.getElementById('header-xp').textContent, '820 XP');
  assert.equal(getUser().xp, 820);
  assert.equal(getHistory().length, 1);
  assert.equal(getHistory()[0].id, 'sess-existing-1');
});

test('signing in with pre-existing offline workouts preserves local XP/streak and pushes offline sessions to server', async () => {
  const pushedPayloads = [];
  const nowIso = new Date().toISOString();
  const { doc, storage } = setupMockBrowser({
    search: '?auth=success',
    fetchHandler: async (url, opts) => {
      if (url === '/api/auth/session') {
        return {
          ok: true,
          status: 200,
          async json() {
            return { user: { id: 'u-kevin', email: 'kevipan@gmail.com', name: 'Kevin' } };
          },
        };
      }
      if (String(url).startsWith('/api/sync/pull')) {
        // Server has an empty or older SQLite-formatted timestamp record
        return {
          ok: true,
          status: 200,
          async json() {
            return {
              updatedAt: '2026-12-01 00:00:00',
              profile: { xp: 0, streak: 0, lastPracticeDate: null },
              settings: {},
              personalRecords: {},
              history: [],
              customWorkouts: [],
            };
          },
        };
      }
      if (url === '/api/sync/push') {
        pushedPayloads.push(JSON.parse(opts.body));
        return { ok: true, status: 200, async json() { return { ok: true }; } };
      }
      return { ok: true, status: 200, async json() { return { ok: true }; } };
    },
  });

  storage.setItem('speakez', JSON.stringify({
    user: { name: 'Kevin', xp: 640, level: 3, streak: 5, lastPracticeDate: nowIso, weeklyGoal: 3 },
    history: [{ id: 'offline-sess-1', workoutName: 'Impromptu Reps', completedAt: nowIso, totalDuration: 180 }],
    personalRecords: { impromptu: { clarity: 8 } },
    customWorkouts: [],
    settings: { restDuration: 30, soundEnabled: true },
  }));

  const { resetAuthState } = await import('../js/utils/auth.js');
  const { invalidateCache } = await import('../js/utils/storage-local.js');
  const { getUser, getHistory } = await import('../js/utils/storage.js');
  const { init } = await import('../js/app.js');

  resetAuthState();
  invalidateCache();
  await init();

  assert.equal(getUser().xp, 640);
  assert.equal(getUser().streak, 5);
  assert.equal(getHistory().length, 1);
  assert.equal(doc.getElementById('header-xp').textContent, '640 XP');
  assert.equal(pushedPayloads.length, 1);
  assert.equal(pushedPayloads[0].profile.xp, 640);
  assert.equal(pushedPayloads[0].history.length, 1);
  assert.equal(pushedPayloads[0].history[0].id, 'offline-sess-1');
});

