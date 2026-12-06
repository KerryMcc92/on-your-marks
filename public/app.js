/* On Your Marks – the app's starting point: screens, tabs and the offline copy (service worker). */

import { BUILD } from './parts/core.js';
import { forgetToday, loadToday, setUpToday } from './parts/today.js';
import { loadPlan, setUpPlan } from './parts/plan.js';
import { loadAlerts, setUpAlerts } from './parts/alerts.js';
import { checkSignedIn, setUpSignIn, signInMessage, signOut } from './parts/account.js';

const SCREENS = ['signin', 'today', 'plan', 'alerts'];

function showSignIn() {
  showScreen('signin');
  document.getElementById('tabs').hidden = true;
}

function showApp(name) {
  if (name) document.getElementById('account-name').textContent = name;
  document.getElementById('tabs').hidden = false;
  showScreen('today');
  refitSoon();
  loadToday();
}

function showScreen(name) {
  for (const screen of SCREENS) {
    document.getElementById(`screen-${screen}`).hidden = screen !== name;
  }
  for (const tab of document.querySelectorAll('.tab')) {
    if (tab.dataset.screen === name) tab.setAttribute('aria-current', 'page');
    else tab.removeAttribute('aria-current');
  }
  window.scrollTo(0, 0);
}

/* iPhone fix (build 009). Opened from the Home Screen, iOS sometimes measures the screen a status bar short at
   first, and the tab bar, pinned to the bottom, sits that much too high until something changes – switching tabs
   put it right. So as the app opens, and when it comes back to the front, the tab bar is taken out and put back,
   which makes iOS measure again. Kerry: "A" (6 Dec 2026). */
function refitTabs() {
  const tabs = document.getElementById('tabs');
  if (tabs.hidden) return;
  tabs.style.display = 'none';
  void tabs.offsetHeight; // reading a size makes the browser lay the page out now, without the tab bar
  tabs.style.display = '';
}

function refitSoon() {
  // now, on the next frame, and once iOS has settled
  refitTabs();
  requestAnimationFrame(refitTabs);
  setTimeout(refitTabs, 350);
}

function setUpRefit() {
  window.addEventListener('pageshow', refitSoon);
  window.addEventListener('resize', refitTabs);
  window.addEventListener('orientationchange', refitSoon);
  document.addEventListener('visibilitychange', () => {
    if (document.visibilityState === 'visible') refitSoon();
  });
}

function setUpTabs() {
  for (const tab of document.querySelectorAll('.tab')) {
    tab.addEventListener('click', () => {
      showScreen(tab.dataset.screen);
      // each tab shows the latest: a change on the Plan shows on Today, and the other way round
      if (tab.dataset.screen === 'today') loadToday();
      if (tab.dataset.screen === 'plan') loadPlan();
      if (tab.dataset.screen === 'alerts') loadAlerts();
    });
  }
}

/* The offline copy. A new version installs and waits; the app offers "A new version is ready" and Mark chooses
   when to refresh, so nothing reloads underneath him mid-workout. */
function setUpOfflineCopy() {
  if (!('serviceWorker' in navigator)) return;
  const bar = document.getElementById('update-bar');
  /* Reload only after Mark tapped Refresh. The very first install also changes the controller (the new worker
     takes charge of the open page), and that must not reload the page under him. */
  let refreshAsked = false;
  const offer = (worker) => {
    bar.hidden = false;
    document.getElementById('update-refresh').onclick = () => {
      refreshAsked = true;
      worker.postMessage({ type: 'SKIP_WAITING' });
    };
  };
  navigator.serviceWorker.addEventListener('controllerchange', () => {
    if (!refreshAsked) return;
    refreshAsked = false;
    window.location.reload();
  });
  navigator.serviceWorker
    .register('/sw.js')
    .then((reg) => {
      if (reg.waiting && navigator.serviceWorker.controller) offer(reg.waiting);
      reg.addEventListener('updatefound', () => {
        const incoming = reg.installing;
        if (!incoming) return;
        incoming.addEventListener('statechange', () => {
          if (incoming.state === 'installed' && navigator.serviceWorker.controller) offer(incoming);
        });
      });
    })
    .catch(() => {
      /* The app works without its offline copy; nothing to tell Mark. */
    });
}

document.getElementById('build-stamp').textContent = BUILD;
setUpTabs();
setUpRefit();
setUpToday(showSignIn);
setUpPlan(showSignIn);
setUpAlerts(showSignIn);
setUpSignIn(showApp);
document.getElementById('btn-signout').addEventListener('click', () => {
  forgetToday();
  signOut(showSignIn);
});
setUpOfflineCopy();

checkSignedIn().then((state) => {
  if (state.signedIn) return showApp(state.name);
  showSignIn();
  if (state.notReady) signInMessage('not-ready');
  else if (state.offline) signInMessage('no-signal');
});
