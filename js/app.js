/**
 * Speak-EZ — App Entry Point
 * Registers screens with the router and boots the app.
 */

import { initRouter, navigateTo, getCurrentScreen } from './lib/router.js';
import { renderOnboarding, cleanupOnboarding } from './screens/onboarding.js';
import { renderHome } from './screens/home.js';
import { renderWorkouts, renderWorkoutDetail } from './screens/workouts.js';
import { renderActiveWorkout, cleanupActiveWorkout } from './screens/active-workout.js';
import { renderWorkoutComplete } from './screens/workout-complete.js';
import { renderHistory } from './screens/history.js';
import { renderPerformance } from './screens/performance.js';
import { renderExercises } from './screens/exercises.js';
import { renderProfile } from './screens/profile.js';
import { renderTracks } from './screens/tracks.js';
import { renderTrackDetail } from './screens/track-detail.js';
import { renderTrackProject } from './screens/track-project.js';
import { renderScenarios } from './screens/scenarios.js';
import { renderScenarioDetail } from './screens/scenario-detail.js';
import { renderScenarioPractice, cleanupScenarioPractice } from './screens/scenario-practice.js';
import { renderInterviewSetup } from './screens/interview-setup.js';
import { renderInterviewPractice, cleanupInterviewPractice } from './screens/interview-practice.js';
import { renderInterviewDrill, cleanupInterviewDrill } from './screens/interview-drill.js';
import { renderInterviewUpload } from './screens/interview-upload.js';
import { renderInterviewHistory } from './screens/interview-history.js';
import { renderIsolation, cleanupIsolation } from './screens/isolation.js';
import { loadAll, getUser, pullAndMerge } from './utils/storage.js';
import { getLevelInfo, getDisplayStreak } from './utils/xp.js';
import { checkSession, isAuthenticated, resetAuthState, syncAuthFromStorage } from './utils/auth.js';
import {
  resolveBootRoute,
  isOnboardingComplete,
  markOnboardingComplete,
  hasLocalProgress,
} from './utils/onboarding.js';
import { initViewport } from './ui/viewport.js';

export function init() {
  initViewport();
  const store = loadAll();
  syncAuthFromStorage();

  initRouter({
    screenMap: {
      'onboarding': renderOnboarding,
      'home': renderHome,
      'workouts': renderWorkouts,
      'workout-detail': renderWorkoutDetail,
      'active-workout': renderActiveWorkout,
      'workout-complete': renderWorkoutComplete,
      'history': renderHistory,
      'performance': renderPerformance,
      'exercises': renderExercises,
      'profile': renderProfile,
      'tracks': renderTracks,
      'track-detail': renderTrackDetail,
      'track-project': renderTrackProject,
      'scenarios': renderScenarios,
      'scenario-detail': renderScenarioDetail,
      'scenario-practice': renderScenarioPractice,
      'interview-setup': renderInterviewSetup,
      'interview-practice': renderInterviewPractice,
      'interview-drill': renderInterviewDrill,
      'interview-upload': renderInterviewUpload,
      'interview-history': renderInterviewHistory,
      'isolation': renderIsolation,
    },
    cleanups: {
      'onboarding': cleanupOnboarding,
      'active-workout': cleanupActiveWorkout,
      'scenario-practice': cleanupScenarioPractice,
      'interview-practice': cleanupInterviewPractice,
      'interview-drill': cleanupInterviewDrill,
      'isolation': cleanupIsolation,
    },
    onHeaderUpdate: updateHeader,
  });

  // Bottom nav
  const tabMap = {
    home: 'home',
    tracks: 'tracks',
    performance: 'performance',
    scenarios: 'scenarios',
    'interview-setup': 'interview-setup',
    profile: 'profile',
  };
  document.querySelectorAll('.nav-item').forEach(item => {
    item.onclick = () => {
      const tab = item.dataset.tab;
      if (tabMap[tab]) navigateTo(tabMap[tab]);
    };
  });

  const params = new URLSearchParams(window.location.search);
  const authParam = params.get('auth');
  const boot = resolveBootRoute({
    authParam,
    authenticated: isAuthenticated(),
    onboardingDone: isOnboardingComplete(),
    hasLocalData: hasLocalProgress(store),
  });

  if (boot.clearUrlAuth) {
    window.history.replaceState({}, '', window.location.pathname + (window.location.hash || ''));
  }
  if (boot.markDone) {
    markOnboardingComplete();
  }
  if (boot.forceFreshSessionCheck) {
    resetAuthState();
  }

  navigateTo(boot.screen, boot.data);

  // Verify session with server in background; auto-bypass onboarding if active cookie exists
  return checkSession().then(async () => {
    if (isAuthenticated()) {
      markOnboardingComplete();
      await pullAndMerge();
      updateHeader();
      const activeScreen = getCurrentScreen();
      if (activeScreen === 'onboarding' || activeScreen === 'home') {
        navigateTo('home');
      }
    }
  });
}

function updateHeader() {
  const user = getUser();
  const level = getLevelInfo(user.xp);
  const displayStreak = getDisplayStreak(user.lastPracticeDate, user.streak);

  const streakEl = document.getElementById('header-streak');
  const xpEl = document.getElementById('header-xp');
  const levelEl = document.getElementById('header-level');

  if (streakEl) streakEl.textContent = displayStreak;
  if (xpEl) xpEl.textContent = `${user.xp} XP`;
  if (levelEl) levelEl.textContent = `LVL ${level.level}`;
}

if (typeof document !== 'undefined') {
  if (document.readyState === 'loading') {
    document.addEventListener('DOMContentLoaded', init);
  } else {
    init();
  }
}
