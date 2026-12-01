/**
 * Cold-start onboarding state, routing rules, and slide definitions.
 */

export const ONBOARDING_STORAGE_KEY = 'speakez_onboarding_done';

export const ONBOARDING_SLIDES = [
  {
    id: 'workouts-isolation',
    stepLabel: '01 / Workouts & Isolation',
    title: 'Log speaking reps like a gym session',
    description:
      'Warm up your voice, run timed impromptu sets, or record a 5-minute Isolation take reviewed across ears, eyes, and words.',
    preview: 'workouts',
  },
  {
    id: 'coaching-clarity',
    stepLabel: '02 / Real-Time Coaching',
    title: 'Cut filler words and lead with your point',
    description:
      'Track speaking pace, spot filler clusters, and verify whether your recommendation landed in the first sentence—before stacked caveats.',
    preview: 'coaching',
  },
  {
    id: 'scenarios-tracks',
    stepLabel: '03 / High-Stakes Practice',
    title: 'Rehearse tough rooms before they count',
    description:
      'Field live follow-up questions in workplace scenarios, drill behavioral and hiring-manager rounds, and level up through structured tracks.',
    preview: 'scenarios',
  },
  {
    id: 'streaks-sync',
    stepLabel: '04 / Progress & Sync',
    title: 'Keep your streak and PRs on every device',
    description:
      'Build a daily speaking habit, hit personal records on clarity and directness, and keep your training log backed up across phone and web.',
    preview: 'sync',
  },
];

export function isOnboardingComplete(storage = getDefaultStorage()) {
  try {
    return storage?.getItem(ONBOARDING_STORAGE_KEY) === '1';
  } catch {
    return false;
  }
}

export function markOnboardingComplete(storage = getDefaultStorage()) {
  try {
    storage?.setItem(ONBOARDING_STORAGE_KEY, '1');
  } catch {
    // Ignore storage quota or private-mode errors
  }
}

export function clearOnboardingComplete(storage = getDefaultStorage()) {
  try {
    storage?.removeItem(ONBOARDING_STORAGE_KEY);
  } catch {
    // Ignore storage errors
  }
}

export function mapAuthCallbackError(authParam) {
  if (!authParam || authParam === 'success') return '';
  const messages = {
    expired: 'That sign-in link expired (links stay active for 15 minutes). Request a fresh link below.',
    already_used: 'That sign-in link was already used. Enter your email for a fresh link.',
    invalid_token: 'That sign-in link is invalid. Enter your email for a new magic link.',
    missing_token: 'That sign-in link was incomplete. Enter your email for a new magic link.',
    error: 'We could not verify that sign-in link. Please request a new one.',
  };
  return messages[authParam] || messages.error;
}

/**
 * Detect whether the device already holds local Speak-EZ training data
 * (workouts, XP, streaks, PRs, custom workouts, or track/focus progress)
 * so returning local users are never trapped in cold-start onboarding.
 */
export function hasLocalProgress(store) {
  if (!store || typeof store !== 'object') return false;
  if (Array.isArray(store.history) && store.history.length > 0) return true;
  if ((Number(store.user?.xp) || 0) > 0) return true;
  if ((Number(store.user?.streak) || 0) > 0) return true;
  if (store.user?.lastPracticeDate) return true;
  if (store.personalRecords && Object.keys(store.personalRecords).length > 0) return true;
  if (Array.isArray(store.customWorkouts) && store.customWorkouts.length > 0) return true;
  if (store.trackProgress && Object.keys(store.trackProgress).length > 0) return true;
  if (store.practiceFocus?.courses && Object.keys(store.practiceFocus.courses).length > 0) return true;
  if (Array.isArray(store.practiceFocus?.pins) && store.practiceFocus.pins.length > 0) return true;
  return false;
}

/**
 * Determine initial screen and side effects at app boot.
 * Active sessions, ?auth=success callbacks, and existing local progress
 * bypass cold-start onboarding straight to home.
 */
export function resolveBootRoute({
  authParam = null,
  authenticated = false,
  onboardingDone = false,
  hasLocalData = false,
} = {}) {
  if (authParam === 'success') {
    return {
      screen: 'home',
      data: {},
      clearUrlAuth: true,
      markDone: true,
      forceFreshSessionCheck: true,
    };
  }

  if (authenticated) {
    return {
      screen: 'home',
      data: {},
      clearUrlAuth: Boolean(authParam),
      markDone: true,
      forceFreshSessionCheck: false,
    };
  }

  if (authParam) {
    return {
      screen: 'onboarding',
      data: {
        step: 'auth',
        mode: 'signin',
        authError: mapAuthCallbackError(authParam),
      },
      clearUrlAuth: true,
      markDone: false,
      forceFreshSessionCheck: false,
    };
  }

  if (onboardingDone || hasLocalData) {
    return {
      screen: 'home',
      data: {},
      clearUrlAuth: false,
      markDone: Boolean(hasLocalData && !onboardingDone),
      forceFreshSessionCheck: false,
    };
  }

  return {
    screen: 'onboarding',
    data: { step: 'slides', slideIndex: 0 },
    clearUrlAuth: false,
    markDone: false,
    forceFreshSessionCheck: false,
  };
}

/**
 * Create normalized onboarding state from optional navigation data.
 */
export function createOnboardingState(initial = {}, slideCount = ONBOARDING_SLIDES.length) {
  const maxIndex = Math.max(0, slideCount - 1);
  const rawIndex = Number.isInteger(initial.slideIndex) ? initial.slideIndex : 0;
  const slideIndex = Math.min(maxIndex, Math.max(0, rawIndex));
  const step = initial.step === 'auth' ? 'auth' : 'slides';
  const mode = initial.mode === 'signin' ? 'signin' : 'signup';
  const authMethod = initial.authMethod === 'magic-link' ? 'magic-link' : 'password';

  return {
    step,
    slideIndex,
    slideCount,
    mode,
    authMethod,
    email: typeof initial.email === 'string' ? initial.email : '',
    password: typeof initial.password === 'string' ? initial.password : '',
    sentEmail: '',
    sending: false,
    statusMessage: '',
    statusTone: '',
    authError: typeof initial.authError === 'string' ? initial.authError : '',
  };
}

/**
 * Advance via the primary "Continue" button:
 * slides 0 -> N-1, then transition to auth step in 'signup' mode.
 */
export function advanceOnboardingState(state) {
  if (state.step !== 'slides') return state;
  if (state.slideIndex < state.slideCount - 1) {
    return {
      ...state,
      slideIndex: state.slideIndex + 1,
    };
  }
  return {
    ...state,
    step: 'auth',
    mode: 'signup',
    sentEmail: '',
    statusMessage: '',
    statusTone: '',
  };
}

/**
 * Jump directly to the Log In step via top-right "Skip".
 */
export function skipOnboardingToSignIn(state) {
  return {
    ...state,
    step: 'auth',
    mode: 'signin',
    sentEmail: '',
    statusMessage: '',
    statusTone: '',
  };
}

/**
 * Move slide index by delta (-1 / +1) for keyboard ArrowLeft / ArrowRight or swipe.
 */
export function stepSlideIndex(state, delta) {
  if (state.step !== 'slides') return state;
  const next = Math.min(state.slideCount - 1, Math.max(0, state.slideIndex + delta));
  if (next === state.slideIndex) return state;
  return {
    ...state,
    slideIndex: next,
  };
}

function getDefaultStorage() {
  try {
    return globalThis.localStorage || null;
  } catch {
    return null;
  }
}
