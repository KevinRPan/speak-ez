/**
 * Cold-Start Onboarding & Magic-Link Entry Screen
 *
 * Guides first-time visitors through Speak-EZ's core training loop with
 * swipeable horizontal cards, then funnels into passwordless magic-link
 * account creation / sign-in (with an offline-only escape hatch on the auth step).
 */

import { navigateTo } from '../lib/router.js';
import { sendMagicLink, authenticateWithPassword } from '../utils/auth.js';
import { pullAndMerge } from '../utils/storage.js';
import {
  ONBOARDING_SLIDES,
  createOnboardingState,
  advanceOnboardingState,
  skipOnboardingToSignIn,
  stepSlideIndex,
  markOnboardingComplete,
} from '../utils/onboarding.js';

const EMAIL_RE = /^[^\s@]+@[^\s@]+\.[^\s@]+$/;
const MIN_PASSWORD_LEN = 8;

let _keydownHandler = null;
let _scrollResetTimer = null;

function esc(value) {
  return String(value ?? '')
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;');
}

function prefersReducedMotion() {
  try {
    return Boolean(globalThis.matchMedia?.('(prefers-reduced-motion: reduce)')?.matches);
  } catch {
    return false;
  }
}

function renderPreview(previewType) {
  if (previewType === 'workouts') {
    return `
      <div class="onboarding-preview" aria-hidden="true">
        <div class="ob-preview-head">
          <span class="ob-preview-tag">Session · Exec Reps</span>
          <span class="ob-preview-meta">8 min · 3 sets</span>
        </div>
        <div class="ob-drill-list">
          <div class="ob-drill-row">
            <span class="ob-drill-idx">01</span>
            <span class="ob-drill-name">Exec Readout</span>
            <span class="ob-drill-spec">2 × 90s</span>
            <span class="ob-drill-badge ob-drill-badge--done">✓ Logged</span>
          </div>
          <div class="ob-drill-row ob-drill-row--active">
            <span class="ob-drill-idx">02</span>
            <span class="ob-drill-name">Triple Step</span>
            <span class="ob-drill-spec">1 × 75s</span>
            <span class="ob-drill-badge ob-drill-badge--live">0:48 left</span>
          </div>
          <div class="ob-drill-row">
            <span class="ob-drill-idx">03</span>
            <span class="ob-drill-name">5-Min Isolation</span>
            <span class="ob-drill-spec">3 passes</span>
            <span class="ob-drill-badge">Next</span>
          </div>
        </div>
      </div>
    `;
  }

  if (previewType === 'coaching') {
    return `
      <div class="onboarding-preview" aria-hidden="true">
        <div class="ob-metrics-strip">
          <div class="ob-metric">
            <span class="ob-metric-val ob-tone-good">142 WPM</span>
            <span class="ob-metric-lbl">Steady pace</span>
          </div>
          <div class="ob-metric">
            <span class="ob-metric-val ob-tone-accent">0 Fillers</span>
            <span class="ob-metric-lbl">Clean take</span>
          </div>
          <div class="ob-metric">
            <span class="ob-metric-val ob-tone-warn">Line 1</span>
            <span class="ob-metric-lbl">Led with call</span>
          </div>
        </div>
        <p class="ob-transcript-line">
          <del>Um, just a quick bit of context—</del>
          Ship the ranking update Friday; latency stays under 120ms.
        </p>
        <div class="ob-verdict-row">
          <span>Recommendation: <strong>Led with it</strong></span>
          <span>Caveats: <strong>One</strong></span>
        </div>
      </div>
    `;
  }

  if (previewType === 'scenarios') {
    return `
      <div class="onboarding-preview" aria-hidden="true">
        <div class="ob-preview-head">
          <span class="ob-preview-tag">Live Follow-Up · Round 2/3</span>
          <span class="ob-preview-meta">75s cap</span>
        </div>
        <blockquote class="ob-prompt-quote">
          “Accuracy is up, but page load slipped. What do you want me to do?”
        </blockquote>
        <div class="ob-meter-row">
          <div class="ob-meter-track">
            <div class="ob-meter-fill" style="width: 64%;"></div>
          </div>
          <span class="ob-meter-time">0:48 / 1:15</span>
        </div>
        <div class="ob-track-foot">
          <span>Executive Communication · Level 1</span>
          <span class="ob-tone-blue">3/3 reps ✓</span>
        </div>
      </div>
    `;
  }

  return `
    <div class="onboarding-preview" aria-hidden="true">
      <div class="ob-preview-head">
        <span class="ob-preview-tag">Training Streak</span>
        <span class="ob-preview-meta ob-tone-accent">12 days</span>
      </div>
      <div class="week-dots ob-week-dots">
        <div class="week-dot completed">✓</div>
        <div class="week-dot completed">✓</div>
        <div class="week-dot completed">✓</div>
        <div class="week-dot completed">✓</div>
        <div class="week-dot today">F</div>
        <div class="week-dot">S</div>
        <div class="week-dot">S</div>
      </div>
      <div class="ob-level-strip">
        <span class="level-badge">LVL 4</span>
        <div class="level-progress">
          <div class="level-progress-fill" style="width: 68%;"></div>
        </div>
        <span class="ob-level-xp">680 XP</span>
      </div>
      <div class="ob-sync-foot">
        ✓ Synced across phone &amp; desktop · PR: 9.2 Directness
      </div>
    </div>
  `;
}

function renderSlidesView(state) {
  return `
    <section class="onboarding-screen" aria-labelledby="onboarding-heading">
      <header class="onboarding-topbar">
        <div class="onboarding-brand">Speak<span>-EZ</span></div>
        <button type="button" class="onboarding-skip-btn" id="onboarding-skip-btn">
          Skip
        </button>
      </header>

      <div class="onboarding-hero">
        <p class="page-kicker">Speaking Training Log</p>
        <h1 class="onboarding-main-title" id="onboarding-heading">Train your voice like an athlete.</h1>
      </div>

      <div
        class="onboarding-carousel"
        id="onboarding-carousel"
        tabindex="0"
        role="region"
        aria-label="Speak-EZ training features"
      >
        ${ONBOARDING_SLIDES.map((slide, idx) => `
          <article
            class="onboarding-slide ${idx === state.slideIndex ? 'is-active' : ''}"
            data-slide-index="${idx}"
            aria-label="Step ${idx + 1} of ${ONBOARDING_SLIDES.length}"
          >
            ${renderPreview(slide.preview)}
            <div class="onboarding-slide-copy">
              <p class="onboarding-step-label">${esc(slide.stepLabel)}</p>
              <h2 class="onboarding-slide-title">${esc(slide.title)}</h2>
              <p class="onboarding-slide-desc">${esc(slide.description)}</p>
            </div>
          </article>
        `).join('')}
      </div>

      <footer class="onboarding-footer">
        <div class="onboarding-dots" role="group" aria-label="Slide progress">
          ${ONBOARDING_SLIDES.map((slide, idx) => `
            <button
              type="button"
              class="onboarding-dot ${idx === state.slideIndex ? 'is-active' : ''}"
              id="onboarding-dot-${idx}"
              data-dot-index="${idx}"
              aria-label="Go to slide ${idx + 1}: ${esc(slide.title)}"
              ${idx === state.slideIndex ? 'aria-current="step"' : ''}
            >
              <span class="onboarding-dot-pill"></span>
            </button>
          `).join('')}
        </div>

        <button type="button" class="btn btn-primary btn-block onboarding-cta" id="onboarding-continue-btn">
          Continue
        </button>
      </footer>
    </section>
  `;
}

function renderAuthView(state) {
  const isSignIn = state.mode === 'signin';

  if (state.sentEmail) {
    return `
      <section class="onboarding-screen onboarding-screen--auth" aria-labelledby="onboarding-auth-heading">
        <header class="onboarding-topbar">
          <button type="button" class="onboarding-back-btn" id="onboarding-back-btn">
            ← Tour
          </button>
          <div class="onboarding-brand">Speak<span>-EZ</span></div>
        </header>

        <div class="card onboarding-auth-card" id="onboarding-inbox-card">
          <p class="page-kicker">Magic Link Sent</p>
          <h1 class="onboarding-auth-title" id="onboarding-auth-heading">
            Check your inbox for your magic link
          </h1>
          <p class="onboarding-auth-sub">
            We sent a one-tap sign-in link to
            <strong class="onboarding-sent-email">${esc(state.sentEmail)}</strong>.
            Open it within 15 minutes to jump straight into training with your synced workouts and streak.
          </p>

          <div
            class="auth-status ${state.statusTone ? `auth-status-${state.statusTone}` : ''}"
            id="onboarding-auth-status"
            role="status"
            aria-live="polite"
          >${esc(state.statusMessage)}</div>

          <div class="onboarding-inbox-actions">
            <button
              type="button"
              class="btn btn-secondary btn-block"
              id="onboarding-resend-btn"
              ${state.sending ? 'disabled' : ''}
            >
              ${state.sending ? 'Sending...' : 'Resend magic link'}
            </button>
            <button type="button" class="btn btn-ghost btn-block" id="onboarding-change-email-btn">
              Use a different email
            </button>
          </div>
        </div>

        <div class="onboarding-offline-wrap">
          <button type="button" class="onboarding-offline-btn" id="onboarding-offline-btn">
            Continue offline on this device
          </button>
        </div>
      </section>
    `;
  }

  const isMagicLink = state.authMethod === 'magic-link';
  const kicker = isSignIn ? 'Sign In' : 'Account & Cloud Sync';
  const heading = isSignIn ? 'Welcome back' : 'Create your account or log in';
  const subtitle = isSignIn
    ? 'Welcome back — sign in to sync your workouts & streaks.'
    : (isMagicLink
        ? 'Enter your email for a one-tap magic link. Your streaks, personal records, and session history sync automatically.'
        : 'Create an account with your email and password—your streaks, personal records, and session history sync automatically across devices.');
  const submitLabel = isMagicLink
    ? (state.sending ? 'Sending magic link...' : (isSignIn ? 'Send Sign-In Link' : 'Send Magic Link'))
    : (state.sending
        ? (isSignIn ? 'Signing in...' : 'Creating account...')
        : (isSignIn ? 'Sign In' : 'Create Account'));
  const toggleLabel = isSignIn
    ? 'New to Speak-EZ? Create an account'
    : 'Already have an account? Sign in';
  const methodToggleLabel = isMagicLink
    ? 'Use email & password instead'
    : 'Prefer an email sign-in link?';

  return `
    <section class="onboarding-screen onboarding-screen--auth" aria-labelledby="onboarding-auth-heading">
      <header class="onboarding-topbar">
        <button type="button" class="onboarding-back-btn" id="onboarding-back-btn">
          ← Tour
        </button>
        <div class="onboarding-brand">Speak<span>-EZ</span></div>
      </header>

      <div class="card onboarding-auth-card" id="onboarding-auth-card">
        <p class="page-kicker">${esc(kicker)}</p>
        <h1 class="onboarding-auth-title" id="onboarding-auth-heading">${esc(heading)}</h1>
        <p class="onboarding-auth-sub" id="onboarding-auth-subtitle">${esc(subtitle)}</p>

        ${state.authError ? `
          <div class="onboarding-auth-alert" id="onboarding-auth-alert" role="alert">
            ${esc(state.authError)}
          </div>
        ` : ''}

        ${!isSignIn ? `
          <ul class="onboarding-perks">
            <li><span class="onboarding-perk-check" aria-hidden="true">✓</span> Sync streaks, XP, and personal records across phone and web</li>
            <li><span class="onboarding-perk-check" aria-hidden="true">✓</span> Back up workout logs, Isolation takes, and track evaluations</li>
            <li><span class="onboarding-perk-check" aria-hidden="true">✓</span> ${isMagicLink ? 'Passwordless magic link—one tap from your inbox' : 'Instant sign-in—no waiting on inbox links'}</li>
          </ul>
        ` : ''}

        <form class="onboarding-auth-form" id="onboarding-auth-form" novalidate>
          <label class="onboarding-field-label" for="onboarding-email-input">Email address</label>
          <input
            type="email"
            class="form-input onboarding-email-input"
            id="onboarding-email-input"
            name="email"
            placeholder="you@email.com"
            autocomplete="email"
            inputmode="email"
            value="${esc(state.email)}"
            ${state.sending ? 'disabled' : ''}
            required
          />
          ${!isMagicLink ? `
            <label class="onboarding-field-label" for="onboarding-password-input">Password</label>
            <input
              type="password"
              class="form-input onboarding-password-input"
              id="onboarding-password-input"
              name="password"
              placeholder="${isSignIn ? 'Enter your password' : 'At least 8 characters'}"
              autocomplete="${isSignIn ? 'current-password' : 'new-password'}"
              minlength="8"
              value="${esc(state.password)}"
              ${state.sending ? 'disabled' : ''}
              required
            />
          ` : ''}
          <button
            type="submit"
            class="btn btn-primary btn-block onboarding-cta"
            id="onboarding-submit-btn"
            ${state.sending ? 'disabled' : ''}
          >
            ${esc(submitLabel)}
          </button>
        </form>

        <div
          class="auth-status ${state.statusTone ? `auth-status-${state.statusTone}` : ''}"
          id="onboarding-auth-status"
          role="status"
          aria-live="polite"
        >${esc(state.statusMessage)}</div>

        <div class="onboarding-mode-row">
          <button type="button" class="onboarding-mode-toggle" id="onboarding-mode-toggle-btn">
            ${esc(toggleLabel)}
          </button>
          <div>
            <button type="button" class="onboarding-method-toggle" id="onboarding-method-toggle-btn">
              ${esc(methodToggleLabel)}
            </button>
          </div>
        </div>
      </div>

      <div class="onboarding-offline-wrap">
        <button type="button" class="onboarding-offline-btn" id="onboarding-offline-btn">
          Continue offline on this device
        </button>
      </div>
    </section>
  `;
}

export function cleanupOnboarding() {
  if (_keydownHandler && typeof document !== 'undefined') {
    document.removeEventListener('keydown', _keydownHandler);
  }
  _keydownHandler = null;
  if (_scrollResetTimer) {
    clearTimeout(_scrollResetTimer);
    _scrollResetTimer = null;
  }
}

export function renderOnboarding(container, initialData = {}) {
  cleanupOnboarding();
  let state = createOnboardingState(initialData, ONBOARDING_SLIDES.length);
  let _programmaticScroll = false;

  function syncSlideSelection(index, { scroll = true } = {}) {
    const clamped = Math.min(state.slideCount - 1, Math.max(0, index));
    state = { ...state, slideIndex: clamped };

    const slides = container.querySelectorAll('.onboarding-slide');
    slides.forEach((el, idx) => {
      el.classList.toggle('is-active', idx === clamped);
    });

    const dots = container.querySelectorAll('.onboarding-dot');
    dots.forEach((dot, idx) => {
      const active = idx === clamped;
      dot.classList.toggle('is-active', active);
      if (active) {
        dot.setAttribute('aria-current', 'step');
      } else {
        dot.removeAttribute('aria-current');
      }
    });

    if (scroll) {
      const carousel = container.querySelector('#onboarding-carousel');
      if (carousel) {
        const targetEl = slides[clamped];
        const left = targetEl?.offsetLeft ?? clamped * (carousel.clientWidth || 0);
        _programmaticScroll = true;
        clearTimeout(_scrollResetTimer);
        _scrollResetTimer = setTimeout(() => {
          _programmaticScroll = false;
        }, 350);

        if (typeof carousel.scrollTo === 'function') {
          carousel.scrollTo({
            left,
            behavior: prefersReducedMotion() ? 'auto' : 'smooth',
          });
        } else {
          carousel.scrollLeft = left;
        }
      }
    }
  }

  async function submitAuth(rawEmail, rawPassword) {
    const email = String(rawEmail ?? '').trim();
    const password = typeof rawPassword === 'string' ? rawPassword : '';

    if (!email || !EMAIL_RE.test(email)) {
      state = {
        ...state,
        email,
        password,
        statusMessage: 'Please enter a valid email address.',
        statusTone: 'error',
      };
      mount();
      container.querySelector('#onboarding-email-input')?.focus?.();
      return;
    }

    if (state.authMethod === 'password' && password.length < MIN_PASSWORD_LEN) {
      state = {
        ...state,
        email,
        password,
        statusMessage: `Password must be at least ${MIN_PASSWORD_LEN} characters.`,
        statusTone: 'error',
      };
      mount();
      container.querySelector('#onboarding-password-input')?.focus?.();
      return;
    }

    state = {
      ...state,
      email,
      password,
      sending: true,
      statusMessage: '',
      statusTone: '',
      authError: '',
    };
    mount();

    if (state.authMethod === 'magic-link') {
      try {
        await sendMagicLink(email);
        state = {
          ...state,
          sending: false,
          sentEmail: email,
          statusMessage: '',
          statusTone: '',
        };
        mount();
      } catch (err) {
        state = {
          ...state,
          sending: false,
          statusMessage: err?.message || 'Failed to send magic link.',
          statusTone: 'error',
        };
        mount();
      }
      return;
    }

    try {
      await authenticateWithPassword(email, password, state.mode);
      markOnboardingComplete();
      try {
        await pullAndMerge({ forcePush: true });
      } catch {
        // Offline / sync error should never block entering Home
      }
      navigateTo('home');
    } catch (err) {
      if (err?.code === 'NO_PASSWORD_SET' && state.mode === 'signin') {
        state = {
          ...state,
          mode: 'signup',
          sending: false,
          statusMessage: 'No password set for this email yet — tap Create Account to save this password and sync.',
          statusTone: '',
        };
        mount();
        return;
      }
      state = {
        ...state,
        sending: false,
        statusMessage: err?.message || 'Sign-in failed.',
        statusTone: 'error',
      };
      mount();
    }
  }

  function wireSlidesEvents() {
    const skipBtn = container.querySelector('#onboarding-skip-btn');
    if (skipBtn) {
      skipBtn.addEventListener('click', () => {
        state = skipOnboardingToSignIn(state);
        mount();
      });
    }

    const continueBtn = container.querySelector('#onboarding-continue-btn');
    if (continueBtn) {
      continueBtn.addEventListener('click', () => {
        const next = advanceOnboardingState(state);
        if (next.step === 'auth') {
          state = next;
          mount();
        } else {
          syncSlideSelection(next.slideIndex, { scroll: true });
        }
      });
    }

    container.querySelectorAll('.onboarding-dot').forEach(dot => {
      dot.addEventListener('click', () => {
        const idx = Number(dot.dataset.dotIndex);
        if (Number.isInteger(idx)) {
          syncSlideSelection(idx, { scroll: true });
        }
      });
    });

    const carousel = container.querySelector('#onboarding-carousel');
    if (carousel) {
      carousel.addEventListener('scroll', () => {
        if (_programmaticScroll) return;
        const width = carousel.clientWidth;
        if (!width) return;
        const nearest = Math.round(carousel.scrollLeft / width);
        if (nearest !== state.slideIndex) {
          syncSlideSelection(nearest, { scroll: false });
        }
      }, { passive: true });

      // Touch swipe gesture support (also works in environments without CSS scroll-snap width)
      let touchStartX = null;
      let touchStartY = null;
      carousel.addEventListener('touchstart', (e) => {
        const touch = e.touches?.[0];
        if (!touch) return;
        touchStartX = touch.clientX;
        touchStartY = touch.clientY;
      }, { passive: true });

      carousel.addEventListener('touchend', (e) => {
        if (touchStartX === null) return;
        const touch = e.changedTouches?.[0];
        if (!touch) return;
        const dx = touch.clientX - touchStartX;
        const dy = touch.clientY - (touchStartY ?? touch.clientY);
        touchStartX = null;
        touchStartY = null;

        // Only handle horizontal flicks when carousel hasn't already scrolled natively
        if (Math.abs(dx) >= 44 && Math.abs(dx) > Math.abs(dy) && !carousel.clientWidth) {
          const next = stepSlideIndex(state, dx < 0 ? 1 : -1);
          if (next.slideIndex !== state.slideIndex) {
            syncSlideSelection(next.slideIndex, { scroll: true });
          }
        }
      }, { passive: true });
    }
  }

  function wireAuthEvents() {
    const backBtn = container.querySelector('#onboarding-back-btn');
    if (backBtn) {
      backBtn.addEventListener('click', () => {
        state = {
          ...state,
          step: 'slides',
          sentEmail: '',
          statusMessage: '',
          statusTone: '',
        };
        mount();
      });
    }

    const emailInput = container.querySelector('#onboarding-email-input');
    if (emailInput) {
      emailInput.addEventListener('input', () => {
        state.email = emailInput.value;
      });
    }

    const passwordInput = container.querySelector('#onboarding-password-input');
    if (passwordInput) {
      passwordInput.addEventListener('input', () => {
        state.password = passwordInput.value;
      });
    }

    const form = container.querySelector('#onboarding-auth-form');
    if (form) {
      form.addEventListener('submit', (e) => {
        e.preventDefault();
        const emailVal = container.querySelector('#onboarding-email-input')?.value ?? state.email;
        const pwdVal = container.querySelector('#onboarding-password-input')?.value ?? state.password;
        submitAuth(emailVal, pwdVal);
      });
    }

    const toggleBtn = container.querySelector('#onboarding-mode-toggle-btn');
    if (toggleBtn) {
      toggleBtn.addEventListener('click', () => {
        state = {
          ...state,
          mode: state.mode === 'signin' ? 'signup' : 'signin',
          statusMessage: '',
          statusTone: '',
          authError: '',
        };
        mount();
      });
    }

    const methodToggleBtn = container.querySelector('#onboarding-method-toggle-btn');
    if (methodToggleBtn) {
      methodToggleBtn.addEventListener('click', () => {
        state = {
          ...state,
          authMethod: state.authMethod === 'magic-link' ? 'password' : 'magic-link',
          statusMessage: '',
          statusTone: '',
          authError: '',
        };
        mount();
      });
    }

    const resendBtn = container.querySelector('#onboarding-resend-btn');
    if (resendBtn) {
      resendBtn.addEventListener('click', async () => {
        const targetEmail = state.sentEmail;
        if (!targetEmail || state.sending) return;
        state = { ...state, sending: true, statusMessage: '', statusTone: '' };
        mount();
        try {
          await sendMagicLink(targetEmail);
          state = {
            ...state,
            sending: false,
            statusMessage: `Sent another link to ${targetEmail}.`,
            statusTone: 'success',
          };
        } catch (err) {
          state = {
            ...state,
            sending: false,
            statusMessage: err?.message || 'Could not resend link.',
            statusTone: 'error',
          };
        }
        mount();
      });
    }

    const changeEmailBtn = container.querySelector('#onboarding-change-email-btn');
    if (changeEmailBtn) {
      changeEmailBtn.addEventListener('click', () => {
        state = {
          ...state,
          sentEmail: '',
          statusMessage: '',
          statusTone: '',
        };
        mount();
        container.querySelector('#onboarding-email-input')?.focus?.();
      });
    }

    const offlineBtn = container.querySelector('#onboarding-offline-btn');
    if (offlineBtn) {
      offlineBtn.addEventListener('click', () => {
        markOnboardingComplete();
        navigateTo('home');
      });
    }
  }

  function mount() {
    if (state.step === 'slides') {
      container.innerHTML = renderSlidesView(state);
      wireSlidesEvents();
      if (state.slideIndex > 0) {
        syncSlideSelection(state.slideIndex, { scroll: true });
      }
    } else {
      container.innerHTML = renderAuthView(state);
      wireAuthEvents();
    }
  }

  _keydownHandler = (e) => {
    if (state.step !== 'slides') return;
    const tag = e.target?.tagName;
    if (tag === 'INPUT' || tag === 'TEXTAREA' || tag === 'SELECT') return;

    if (e.key === 'ArrowRight') {
      e.preventDefault();
      const next = stepSlideIndex(state, 1);
      if (next.slideIndex !== state.slideIndex) {
        syncSlideSelection(next.slideIndex, { scroll: true });
      }
    } else if (e.key === 'ArrowLeft') {
      e.preventDefault();
      const prev = stepSlideIndex(state, -1);
      if (prev.slideIndex !== state.slideIndex) {
        syncSlideSelection(prev.slideIndex, { scroll: true });
      }
    }
  };

  if (typeof document !== 'undefined') {
    document.addEventListener('keydown', _keydownHandler);
  }

  mount();
}
