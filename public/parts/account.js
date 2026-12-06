/* Signing in and out (build 003): the sign-in screen, setting up Face ID with Kerry's code, and signing out.

   Signing out sticks on this phone even if there's no signal: a "signed out" mark is saved first, and while it's
   there the app shows the sign-in screen and keeps asking the Worker to end the session. The mark goes only when
   Mark signs in again. (Lesson from Kerry's other apps: a sign-out that waited for the server could come undone.) */

import { createPasskey, passkeysAvailable, usePasskey } from './passkey.js';

const SIGNED_OUT = 'oym-signed-out';
const WAS_SIGNED_IN = 'oym-was-signed-in';

const byId = (id) => document.getElementById(id);

/* Browser storage can be missing or refuse (private browsing); the app works without it. */
function remember(key, value) {
  try {
    if (value) localStorage.setItem(key, '1');
    else localStorage.removeItem(key);
  } catch {
    /* nothing to do */
  }
}
function recall(key) {
  try {
    return localStorage.getItem(key) === '1';
  } catch {
    return false;
  }
}

/* What Mark reads when something goes wrong. Never a technical reason. */
const SAY = {
  'code-not-recognised': "That code didn't work. Check it with Kerry – each code works once, within 24 hours.",
  'too-many-tries': 'Too many tries for now. Wait a minute, then try again.',
  'passkey-not-accepted': "Face ID didn't work that time. Try again.",
  'passkey-not-recognised': "This phone isn't set up yet. Ask Kerry for a setup code.",
  'try-again': 'That took a little too long. Try again.',
  cancelled: 'Cancelled – tap again when you’re ready.',
  'no-passkeys': 'Face ID can’t be used here. Open On Your Marks from your Home Screen.',
  'no-signal': 'No signal – try again in a moment.',
  'not-ready': 'The app isn’t quite ready yet. Try again later.',
  unknown: 'Something went wrong. Try again.',
};
/* Only the messages above – never a key that happens to exist on every object (say "constructor"), which an odd
   answer from the server could otherwise pick (Semgrep, build 003). */
const said = (code) => (typeof code === 'string' && Object.hasOwn(SAY, code) ? SAY[code] : SAY.unknown);

async function post(path, body) {
  let answer;
  try {
    answer = await fetch(path, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify(body || {}),
      credentials: 'same-origin',
    });
  } catch {
    throw new Error('no-signal');
  }
  let data = {};
  try {
    data = await answer.json();
  } catch {
    /* an empty or broken answer */
  }
  if (!answer.ok)
    throw new Error(typeof data.error === 'string' && Object.hasOwn(SAY, data.error) ? data.error : 'unknown');
  return data;
}

function sayProblem(e) {
  let code = e && e.message;
  if (e && (e.name === 'NotAllowedError' || e.name === 'AbortError')) code = 'cancelled';
  if (e && e.name === 'InvalidStateError') code = 'passkey-not-accepted';
  byId('signin-status').textContent = said(code);
}

/** Asks the Worker whether this phone is signed in. Returns { signedIn, name } or { offline: true }. */
export async function checkSignedIn() {
  if (recall(SIGNED_OUT)) {
    sendSignOut();
    return { signedIn: false };
  }
  try {
    const answer = await fetch('/api/me', { credentials: 'same-origin' });
    if (answer.status === 503) return { signedIn: false, notReady: true };
    const data = await answer.json();
    remember(WAS_SIGNED_IN, !!data.signedIn);
    return { signedIn: !!data.signedIn, name: data.name };
  } catch {
    // No signal: someone who was signed in can still see the app from its offline copy.
    return recall(WAS_SIGNED_IN) ? { signedIn: true, offline: true } : { signedIn: false, offline: true };
  }
}

function sendSignOut() {
  try {
    fetch('/api/signout', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: '{}',
      credentials: 'same-origin',
      keepalive: true,
    }).catch(() => {});
  } catch {
    /* tried; the mark stays, so it's tried again next time */
  }
}

/** Signs out on this phone at once, then tells the Worker (without waiting). */
export function signOut(onSignedOut) {
  remember(SIGNED_OUT, true);
  remember(WAS_SIGNED_IN, false);
  sendSignOut();
  onSignedOut();
}

function signedIn(name, onSignedIn) {
  remember(SIGNED_OUT, false);
  remember(WAS_SIGNED_IN, true);
  byId('signin-status').textContent = '';
  onSignedIn(name);
}

/** Sets up the sign-in screen's buttons. onSignedIn(name) runs once Mark is in. */
export function setUpSignIn(onSignedIn) {
  const busy = (button, on) => {
    button.disabled = on;
    button.setAttribute('aria-busy', String(on));
  };

  byId('btn-signin').addEventListener('click', async () => {
    const button = byId('btn-signin');
    byId('signin-status').textContent = '';
    if (!passkeysAvailable()) return sayProblem(new Error('no-passkeys'));
    busy(button, true);
    try {
      const start = await post('/api/signin/start');
      const response = await usePasskey(start.options);
      const done = await post('/api/signin/finish', { challengeId: start.challengeId, response });
      signedIn(done.name, onSignedIn);
    } catch (e) {
      sayProblem(e);
    } finally {
      busy(button, false);
    }
  });

  byId('btn-show-setup').addEventListener('click', () => {
    byId('setup-form').hidden = false;
    byId('btn-show-setup').hidden = true;
    byId('setup-code').focus();
  });

  byId('setup-form').addEventListener('submit', async (event) => {
    event.preventDefault();
    const button = byId('btn-setup');
    byId('signin-status').textContent = '';
    const code = byId('setup-code').value.trim();
    if (!code) {
      byId('signin-status').textContent = 'Type in the setup code from Kerry first.';
      return;
    }
    if (!passkeysAvailable()) return sayProblem(new Error('no-passkeys'));
    busy(button, true);
    try {
      const start = await post('/api/setup/start', { code });
      const response = await createPasskey(start.options);
      const done = await post('/api/setup/finish', { challengeId: start.challengeId, response });
      byId('setup-code').value = '';
      signedIn(done.name, onSignedIn);
    } catch (e) {
      sayProblem(e);
    } finally {
      busy(button, false);
    }
  });
}

/** Shows a message on the sign-in screen (e.g. no signal, not ready). */
export function signInMessage(code) {
  byId('signin-status').textContent = said(code);
}
