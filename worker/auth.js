/* Signing in with a passkey (build 003).

   Kerry's choices (6 Dec 2026): passkeys (Face ID) rather than emailed codes; a one-time setup code Kerry makes in
   Neon's SQL Editor (the AI never sees one); a session that lasts until it goes 90 days unused.

   The Worker does the passkey arithmetic (SimpleWebAuthn); the database decides everything else – whether a setup
   code is good, that each challenge is used once and within 5 minutes, that a passkey isn't revoked and its counter
   never goes backwards, and whether a session is live. The session token is 32 random bytes in a cookie the page's
   scripts can't read (HttpOnly), sent only to this site (SameSite=Strict, __Host-); the database keeps only its hash.

   Requests that change anything must come from the app's own page (the Origin header must be APP_ORIGIN). */

import {
  generateAuthenticationOptions,
  generateRegistrationOptions,
  verifyAuthenticationResponse,
  verifyRegistrationResponse,
} from '@simplewebauthn/server';
import { isoBase64URL } from '@simplewebauthn/server/helpers';

/* The cookie: __Host- and Secure on the real (https) addresses. Only the checks run on plain http://localhost, where
   browsers differ on Secure cookies, so there it is a plain cookie (still HttpOnly and SameSite=Strict). */
function cookie(env) {
  const secure = where(env).origin.startsWith('https://');
  return { name: secure ? '__Host-oym_session' : 'oym_session', flags: secure ? '; Secure' : '' };
}
const SESSION_SECONDS = 90 * 24 * 60 * 60;
const MAX_BODY = 20000;

/** An answer the app can show: status, and a short code the app turns into Mark's words. Never a reason. */
export class Refusal extends Error {
  constructor(status, code) {
    super(code);
    this.status = status;
    this.code = code;
  }
}

function randomBase64url(bytes = 32) {
  return isoBase64URL.fromBuffer(crypto.getRandomValues(new Uint8Array(bytes)));
}

function where(env) {
  if (!env.APP_ORIGIN) throw new Error('APP_ORIGIN is not set');
  const origin = new URL(env.APP_ORIGIN).origin;
  return { origin, rpID: new URL(origin).hostname };
}

/** Changes only from the app's own page. */
export function checkOrigin(request, env) {
  if (request.headers.get('Origin') !== where(env).origin) throw new Refusal(403, 'wrong-origin');
}

export async function readJson(request) {
  const text = await request.text();
  if (text.length > MAX_BODY) throw new Refusal(413, 'too-big');
  try {
    const value = JSON.parse(text || '{}');
    if (!value || typeof value !== 'object' || Array.isArray(value)) throw new Error('not an object');
    return value;
  } catch {
    throw new Refusal(400, 'bad-request');
  }
}

export function tokenFrom(request, env) {
  const wanted = cookie(env).name;
  const cookies = request.headers.get('Cookie') || '';
  for (const part of cookies.split(';')) {
    const [name, ...rest] = part.trim().split('=');
    if (name === wanted) {
      const value = rest.join('=');
      return /^[A-Za-z0-9_-]{43}$/.test(value) ? value : null;
    }
  }
  return null;
}

export function sessionCookie(env, token) {
  const c = cookie(env);
  return `${c.name}=${token}; Path=/; Max-Age=${SESSION_SECONDS}; HttpOnly${c.flags}; SameSite=Strict`;
}

export function clearCookie(env) {
  const c = cookie(env);
  return `${c.name}=; Path=/; Max-Age=0; HttpOnly${c.flags}; SameSite=Strict`;
}

/** Runs one api function and returns its single value. The database's refusals become Refusals: 42501 (not
    allowed), 55000 (not now – e.g. ticking on a rest day), 22023 (a value the database won't take). */
export async function call(sql, text, params, refusal = 'refused') {
  let rows;
  try {
    rows = await sql.query(text, params);
  } catch (e) {
    if (e && e.code === '42501') throw new Refusal(401, refusal);
    if (e && e.code === '55000') throw new Refusal(409, 'not-now');
    if (e && e.code === '22023') throw new Refusal(400, 'bad-request');
    throw e;
  }
  return rows && rows[0] ? rows[0].v : null;
}

const PASSKEY_NAME = 'On Your Marks';

/* ---------- setting up a passkey with a setup code ---------- */

export async function setupStart(sql, env, body) {
  const { rpID } = where(env);
  const code = typeof body.code === 'string' ? body.code.slice(0, 40) : '';
  const challenge = randomBase64url();
  const found = await call(sql, 'select api.setup_start_limited($1, $2) as v', [code, challenge]);
  if (found.refused === 'too-many-tries') throw new Refusal(429, 'too-many-tries');
  if (found.refused) throw new Refusal(401, 'code-not-recognised');
  const options = await generateRegistrationOptions({
    rpName: PASSKEY_NAME,
    rpID,
    userName: found.name,
    userDisplayName: found.name,
    userID: new TextEncoder().encode(found.personId),
    challenge: isoBase64URL.toBuffer(challenge),
    attestationType: 'none',
    excludeCredentials: found.existing.map((id) => ({ id })),
    authenticatorSelection: { residentKey: 'required', userVerification: 'required' },
    timeout: 120000,
  });
  return { challengeId: found.challengeId, options };
}

export async function setupFinish(sql, env, body) {
  const { origin, rpID } = where(env);
  if (typeof body.challengeId !== 'string' || !body.response) throw new Refusal(400, 'bad-request');
  const taken = await call(
    sql,
    'select api.challenge_take($1::uuid, $2) as v',
    [body.challengeId, 'register'],
    'try-again',
  ).catch((e) => {
    if (e instanceof Refusal) throw e;
    throw new Refusal(401, 'try-again'); // not a challenge id at all
  });
  let verified;
  try {
    verified = await verifyRegistrationResponse({
      response: body.response,
      expectedChallenge: taken.challenge,
      expectedOrigin: origin,
      expectedRPID: rpID,
      requireUserVerification: true,
    });
  } catch {
    throw new Refusal(401, 'passkey-not-accepted');
  }
  if (!verified.verified || !verified.registrationInfo) throw new Refusal(401, 'passkey-not-accepted');
  const { credential } = verified.registrationInfo;
  const token = randomBase64url();
  const done = await call(
    sql,
    'select api.setup_finish($1::uuid, $2, $3, $4, $5::text[], $6) as v',
    [
      taken.setupCodeId,
      credential.id,
      isoBase64URL.fromBuffer(credential.publicKey),
      credential.counter,
      (credential.transports || []).slice(0, 8),
      token,
    ],
    'code-not-recognised',
  );
  return { token, name: done.name };
}

/* ---------- signing in with the passkey ---------- */

export async function signinStart(sql, env) {
  const { rpID } = where(env);
  const challenge = randomBase64url();
  const started = await call(sql, 'select api.signin_start_limited($1) as v', [challenge]);
  if (started.refused === 'too-many-tries') throw new Refusal(429, 'too-many-tries');
  const options = await generateAuthenticationOptions({
    rpID,
    challenge: isoBase64URL.toBuffer(challenge),
    userVerification: 'required',
    allowCredentials: [],
    timeout: 120000,
  });
  return { challengeId: started.challengeId, options };
}

export async function signinFinish(sql, env, body) {
  const { origin, rpID } = where(env);
  const response = body.response;
  if (typeof body.challengeId !== 'string' || !response || typeof response.id !== 'string') {
    throw new Refusal(400, 'bad-request');
  }
  const taken = await call(sql, 'select api.challenge_take($1::uuid, $2) as v', [body.challengeId, 'sign-in']).catch(
    (e) => {
      if (e instanceof Refusal) throw e;
      throw new Refusal(401, 'try-again');
    },
  );
  const key = await call(sql, 'select api.passkey_for_signin($1) as v', [response.id.slice(0, 1400)]);
  if (!key) throw new Refusal(401, 'passkey-not-recognised');
  let verified;
  try {
    verified = await verifyAuthenticationResponse({
      response,
      expectedChallenge: taken.challenge,
      expectedOrigin: origin,
      expectedRPID: rpID,
      credential: {
        id: response.id,
        publicKey: isoBase64URL.toBuffer(key.publicKey),
        counter: Number(key.counter),
        transports: key.transports,
      },
      requireUserVerification: true,
    });
  } catch {
    throw new Refusal(401, 'passkey-not-accepted');
  }
  if (!verified.verified) throw new Refusal(401, 'passkey-not-accepted');
  const token = randomBase64url();
  const done = await call(
    sql,
    'select api.signin_finish($1, $2, $3) as v',
    [response.id, verified.authenticationInfo.newCounter, token],
    'passkey-not-accepted',
  );
  return { token, name: done.name };
}

/* ---------- the session ---------- */

/** Who is signed in, or null. */
export async function whoami(sql, env, request) {
  const token = tokenFrom(request, env);
  if (!token) return null;
  try {
    return await call(sql, 'select api.whoami($1) as v', [token]);
  } catch (e) {
    if (e instanceof Refusal) return null;
    throw e;
  }
}

export async function signout(sql, env, request) {
  const token = tokenFrom(request, env);
  if (token) await call(sql, 'select api.signout($1) as v', [token]);
}
