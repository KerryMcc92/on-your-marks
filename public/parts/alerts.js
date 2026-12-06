/* The Alerts screen (build 007): turning alerts on for this phone, the times, the rest-day message, and a test.

   Kerry's choices (6 Dec 2026, "A A A"): the app's own signing key (made by the Worker); starting times 7:30 and
   19:00 with the rest-day message on; every phone that turns alerts on gets them.

   On an iPhone, alerts only work once the app is on the Home Screen and opened from there – the screen says so. */

import { el } from './core.js';

const byId = (id) => document.getElementById(id);

let whenSignedOut = () => {};
let publicKey = null;

/* ---------- talking to the Worker ---------- */

async function ask(path, body = {}) {
  let answer;
  try {
    answer = await fetch(path, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify(body),
      credentials: 'same-origin',
    });
  } catch {
    throw new Error('no-signal');
  }
  if (answer.status === 401) throw new Error('signed-out');
  if (answer.status === 409) throw new Error('too-many-tests');
  if (!answer.ok) throw new Error('unknown');
  return answer.json();
}

const PROBLEMS = {
  'no-signal': 'No signal – that wasn’t saved. Try again in a moment.',
  'too-many-tests': 'That’s plenty of test alerts for now – try again in an hour.',
  unknown: 'Something went wrong. Try again.',
};

function say(text) {
  byId('alerts-status').textContent = text || '';
}

async function attempt(work) {
  say('');
  try {
    return await work();
  } catch (e) {
    if (e.message === 'signed-out') {
      whenSignedOut();
      return null;
    }
    say(PROBLEMS[e.message] || PROBLEMS.unknown);
    return null;
  }
}

/* ---------- this phone ---------- */

function bytes(base64url) {
  let s = base64url.replace(/-/g, '+').replace(/_/g, '/');
  while (s.length % 4) s += '=';
  return Uint8Array.from(atob(s), (c) => c.charCodeAt(0));
}

const supported = () => 'serviceWorker' in navigator && 'PushManager' in window && 'Notification' in window;

/** An iPhone or iPad using Safari, not the Home Screen app: alerts aren't possible there. */
function needsHomeScreen() {
  const apple =
    /iPhone|iPad|iPod/.test(navigator.userAgent) || (navigator.maxTouchPoints > 1 && /Mac/.test(navigator.userAgent));
  const installed = navigator.standalone === true || window.matchMedia('(display-mode: standalone)').matches;
  return apple && !installed;
}

async function currentSubscription() {
  const reg = await navigator.serviceWorker.ready;
  return reg.pushManager.getSubscription();
}

function showPhone(state) {
  const words = {
    on: 'Alerts are on for this phone.',
    off: 'Alerts are off on this phone.',
    home: 'To get alerts on an iPhone, On Your Marks needs to be on your Home Screen first:',
    blocked: 'Alerts are blocked for On Your Marks. Turn them on in your phone’s Settings, then come back here.',
    unsupported: 'This browser can’t show alerts.',
  };
  byId('alerts-phone-status').textContent = words[state];
  byId('alerts-home-guide').hidden = state !== 'home';
  byId('btn-alerts-on').hidden = state !== 'off';
  byId('btn-alerts-off').hidden = state !== 'on';
}

async function checkPhone() {
  if (needsHomeScreen()) return showPhone('home');
  if (!supported()) return showPhone('unsupported');
  if (Notification.permission === 'denied') return showPhone('blocked');
  const sub = await currentSubscription().catch(() => null);
  if (!sub) return showPhone('off');
  showPhone('on');
  // keep the Worker's record of this phone up to date (its keys can change)
  const json = sub.toJSON();
  attempt(() => ask('/api/alerts/subscribe', { endpoint: json.endpoint, keys: json.keys }));
}

async function turnOn() {
  say('');
  const permission = await Notification.requestPermission();
  if (permission !== 'granted') return showPhone(permission === 'denied' ? 'blocked' : 'off');
  const reg = await navigator.serviceWorker.ready;
  let sub;
  try {
    sub = await reg.pushManager.subscribe({ userVisibleOnly: true, applicationServerKey: bytes(publicKey) });
  } catch {
    say('This phone couldn’t turn alerts on just now. Try again in a moment.');
    return;
  }
  const json = sub.toJSON();
  const settings = await attempt(() => ask('/api/alerts/subscribe', { endpoint: json.endpoint, keys: json.keys }));
  if (settings) {
    showPhone('on');
    showSettings(settings);
    say('Alerts are on. Try a test alert to check.');
  }
}

async function turnOff() {
  const sub = await currentSubscription().catch(() => null);
  if (sub) {
    await sub.unsubscribe().catch(() => {});
    const settings = await attempt(() => ask('/api/alerts/unsubscribe', { endpoint: sub.endpoint }));
    if (settings) showSettings(settings);
  }
  showPhone('off');
  say('Alerts are off on this phone.');
}

/* ---------- the times ---------- */

function quarterHours(from, to) {
  const out = [];
  for (let m = from * 60; m <= to * 60 + 45; m += 15) {
    out.push(`${String(Math.floor(m / 60)).padStart(2, '0')}:${String(m % 60).padStart(2, '0')}`);
  }
  return out;
}

/** "07:30" as people say it: "7:30am". */
function timeWords(hhmm) {
  const [h, m] = hhmm.split(':').map(Number);
  const suffix = h < 12 ? 'am' : 'pm';
  const hour = h % 12 === 0 ? 12 : h % 12;
  return `${hour}:${String(m).padStart(2, '0')}${suffix}`;
}

function fillTimes(select, from, to) {
  select.replaceChildren(...quarterHours(from, to).map((t) => el('option', { value: t, text: timeWords(t) })));
}

function showSettings(s) {
  byId('alert-morning-on').checked = s.morningOn;
  byId('alert-morning').value = s.morning;
  byId('alert-morning').disabled = !s.morningOn;
  byId('alert-evening-on').checked = s.eveningOn;
  byId('alert-evening').value = s.evening;
  byId('alert-evening').disabled = !s.eveningOn;
  byId('alert-rest').checked = s.restOn;
}

async function save(change) {
  const s = await attempt(() => ask('/api/alerts/save', { settings: change }));
  if (s) {
    showSettings(s);
    say('Saved.');
  }
}

/** Loads the screen. */
export async function loadAlerts() {
  const s = await attempt(() => ask('/api/alerts'));
  if (!s) return;
  publicKey = s.publicKey;
  showSettings(s);
  await checkPhone();
}

/** Sets up the screen's controls once. onSignedOut: the session has ended – show the sign-in screen. */
export function setUpAlerts(onSignedOut) {
  whenSignedOut = onSignedOut;
  fillTimes(byId('alert-morning'), 5, 11);
  fillTimes(byId('alert-evening'), 15, 22);
  byId('btn-alerts-on').addEventListener('click', turnOn);
  byId('btn-alerts-off').addEventListener('click', turnOff);
  byId('alert-morning-on').addEventListener('change', (e) => save({ morningOn: e.target.checked }));
  byId('alert-morning').addEventListener('change', (e) => save({ morning: e.target.value }));
  byId('alert-evening-on').addEventListener('change', (e) => save({ eveningOn: e.target.checked }));
  byId('alert-evening').addEventListener('change', (e) => save({ evening: e.target.value }));
  byId('alert-rest').addEventListener('change', (e) => save({ restOn: e.target.checked }));
  byId('btn-alerts-test').addEventListener('click', async () => {
    const r = await attempt(() => ask('/api/alerts/test'));
    if (!r) return;
    if (r.phones === 0) say('Turn on alerts on this phone first.');
    else if (r.sent > 0) say('Sent – it should arrive in a few seconds.');
    else say('Couldn’t reach this phone’s alert service – try again later.');
  });
}
