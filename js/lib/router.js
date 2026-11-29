/**
 * Router — direct navigation without CustomEvent indirection.
 *
 * Screens import `navigateTo` and call it directly.
 * app.js calls `initRouter` once at startup to register the screen map.
 */

let screens = {};
let currentScreen = null;
let headerUpdateFn = null;
let cleanupFns = {};

export function initRouter({ screenMap, onHeaderUpdate, cleanups }) {
  screens = screenMap;
  currentScreen = null;
  headerUpdateFn = onHeaderUpdate || null;
  cleanupFns = cleanups || {};
}

export function getCurrentScreen() {
  return currentScreen;
}

export function navigateTo(screen, data = {}) {
  const renderFn = screens[screen];
  if (!renderFn) {
    console.error(`Unknown screen: ${screen}`);
    return;
  }

  // Cleanup previous screen if needed
  if (currentScreen && cleanupFns[currentScreen]) {
    cleanupFns[currentScreen]();
  }

  currentScreen = screen;

  const container = document.querySelector('.screen-container');
  container.scrollTop = 0;
  container.innerHTML = '';
  container.onclick = null;

  try {
    renderFn(container, data);
  } catch (err) {
    console.error(`Failed to render screen: ${screen}`, err);
    container.innerHTML = `
      <div class="screen">
        <div class="card" style="margin-top: 24px;">
          <div class="h3" style="margin-bottom: 8px;">Something went wrong</div>
          <div class="text-secondary" style="margin-bottom: 12px;">We hit an error while opening this screen.</div>
          <button class="btn btn-primary" data-action="router-recover">Go Home</button>
        </div>
      </div>
    `;
    container.onclick = (e) => {
      const action = e.target.closest('[data-action]');
      if (action?.dataset.action === 'router-recover') {
        navigateTo('home');
      }
    };
    document.body.classList.remove('chrome-hidden');
    const headerEl = document.querySelector('.header');
    const navEl = document.querySelector('.bottom-nav');
    if (headerEl) headerEl.style.display = '';
    if (navEl) navEl.style.display = '';
    return;
  }

  if (headerUpdateFn) headerUpdateFn();
  updateNav(screen);

  const hideChrome = [
    'onboarding',
    'active-workout',
    'workout-complete',
    'scenario-practice',
    'interview-practice',
  ].includes(screen);
  document.body.classList.toggle('chrome-hidden', hideChrome);
  const headerEl = document.querySelector('.header');
  const navEl = document.querySelector('.bottom-nav');
  if (headerEl) headerEl.style.display = hideChrome ? 'none' : '';
  if (navEl) navEl.style.display = hideChrome ? 'none' : '';
}

function updateNav(screen) {
  const screenToTab = {
    'onboarding': null,
    'home': 'home',
    'workouts': 'home',
    'workout-detail': 'home',
    'active-workout': null,
    'workout-complete': null,
    'history': 'performance',
    'performance': 'performance',
    'exercises': 'home',
    'profile': 'profile',
    'scenarios': 'scenarios',
    'scenario-detail': 'scenarios',
    'scenario-practice': null,
    'tracks': 'tracks',
    'track-detail': 'tracks',
    'track-project': 'tracks',
    'interview-setup': 'interview-setup',
    'interview-practice': null,
    'interview-drill': 'interview-setup',
    'interview-upload': 'interview-setup',
    'interview-history': 'interview-setup',
    'isolation': 'home',
  };

  const activeTab = Object.prototype.hasOwnProperty.call(screenToTab, screen)
    ? screenToTab[screen]
    : 'home';
  document.querySelectorAll('.nav-item').forEach(item => {
    const isActive = item.dataset.tab === activeTab;
    item.classList.toggle('active', isActive);
    if (isActive) {
      item.setAttribute('aria-current', 'page');
    } else {
      item.removeAttribute('aria-current');
    }
  });
}
