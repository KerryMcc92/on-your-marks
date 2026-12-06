/* Sending alerts to phones – Web Push (build 007), written here with the Worker's own Web Crypto rather than a
   library, so every step can be checked (tests/worker.test.mjs decrypts what this sends).

   - The message is encrypted for the one phone it's going to (RFC 8291, "aes128gcm"): only that phone can read
     it, not the push service in between.
   - Each request is signed with the app's key (VAPID, RFC 8292), so push services know it's really this app.
   - The key is made by the Worker itself the first time it's needed and kept in the database's private area
     (Kerry: "A", 6 Dec 2026). Nobody sees or types it. */

const enc = new TextEncoder();

export function toBase64url(bytes) {
  let binary = '';
  for (const b of new Uint8Array(bytes)) binary += String.fromCharCode(b);
  return btoa(binary).replace(/\+/g, '-').replace(/\//g, '_').replace(/=+$/, '');
}

export function fromBase64url(text) {
  let s = text.replace(/-/g, '+').replace(/_/g, '/');
  while (s.length % 4) s += '=';
  return Uint8Array.from(atob(s), (c) => c.charCodeAt(0));
}

function join(...parts) {
  const out = new Uint8Array(parts.reduce((n, p) => n + p.length, 0));
  let at = 0;
  for (const p of parts) {
    out.set(p, at);
    at += p.length;
  }
  return out;
}

async function hkdf(salt, ikm, info, length) {
  const key = await crypto.subtle.importKey('raw', ikm, 'HKDF', false, ['deriveBits']);
  return new Uint8Array(await crypto.subtle.deriveBits({ name: 'HKDF', hash: 'SHA-256', salt, info }, key, length * 8));
}

/** A new signing key: { publicKey (base64url, 65 bytes uncompressed), privateJwk }. */
export async function makeSigningKey() {
  const pair = await crypto.subtle.generateKey({ name: 'ECDSA', namedCurve: 'P-256' }, true, ['sign', 'verify']);
  const publicKey = toBase64url(await crypto.subtle.exportKey('raw', pair.publicKey));
  const jwk = await crypto.subtle.exportKey('jwk', pair.privateKey);
  return { publicKey, privateJwk: { kty: jwk.kty, crv: jwk.crv, x: jwk.x, y: jwk.y, d: jwk.d } };
}

/** The signed token that goes with each request (VAPID): good for 12 hours, for one push service. */
export async function vapidToken(endpoint, key, subject) {
  const header = toBase64url(enc.encode(JSON.stringify({ typ: 'JWT', alg: 'ES256' })));
  const claims = toBase64url(
    enc.encode(
      JSON.stringify({ aud: new URL(endpoint).origin, exp: Math.floor(Date.now() / 1000) + 12 * 3600, sub: subject }),
    ),
  );
  const signingKey = await crypto.subtle.importKey(
    'jwk',
    { ...key.privateJwk, ext: true },
    { name: 'ECDSA', namedCurve: 'P-256' },
    false,
    ['sign'],
  );
  const signature = await crypto.subtle.sign(
    { name: 'ECDSA', hash: 'SHA-256' },
    signingKey,
    enc.encode(`${header}.${claims}`),
  );
  return `${header}.${claims}.${toBase64url(signature)}`;
}

/** Encrypts a message for one phone (RFC 8291). Returns the request body. */
export async function encryptFor(phone, message) {
  const uaPublic = fromBase64url(phone.p256dh);
  const authSecret = fromBase64url(phone.auth);
  const ours = await crypto.subtle.generateKey({ name: 'ECDH', namedCurve: 'P-256' }, true, ['deriveBits']);
  const asPublic = new Uint8Array(await crypto.subtle.exportKey('raw', ours.publicKey));
  const theirs = await crypto.subtle.importKey('raw', uaPublic, { name: 'ECDH', namedCurve: 'P-256' }, false, []);
  const shared = new Uint8Array(await crypto.subtle.deriveBits({ name: 'ECDH', public: theirs }, ours.privateKey, 256));

  const ikm = await hkdf(authSecret, shared, join(enc.encode('WebPush: info\0'), uaPublic, asPublic), 32);
  const salt = crypto.getRandomValues(new Uint8Array(16));
  const cek = await hkdf(salt, ikm, enc.encode('Content-Encoding: aes128gcm\0'), 16);
  const nonce = await hkdf(salt, ikm, enc.encode('Content-Encoding: nonce\0'), 12);

  const plain = join(enc.encode(message), new Uint8Array([2])); // one record: the message, then the end mark
  const aes = await crypto.subtle.importKey('raw', cek, 'AES-GCM', false, ['encrypt']);
  const sealed = new Uint8Array(await crypto.subtle.encrypt({ name: 'AES-GCM', iv: nonce }, aes, plain));

  const recordSize = new Uint8Array([0, 0, 16, 0]); // 4096
  return join(salt, recordSize, new Uint8Array([asPublic.length]), asPublic, sealed);
}

/**
 * Sends one alert to one phone. Returns { ok, gone }: gone means the push service says the phone has turned alerts
 * off or no longer exists (404/410), so it should be forgotten.
 */
export async function sendTo(phone, alert, key, subject, fetchFn = fetch) {
  const body = await encryptFor(
    phone,
    JSON.stringify({ title: alert.title, body: alert.body, tag: alert.tag || alert.kind }),
  );
  const token = await vapidToken(phone.endpoint, key, subject);
  try {
    const answer = await fetchFn(phone.endpoint, {
      method: 'POST',
      headers: {
        'Content-Type': 'application/octet-stream',
        'Content-Encoding': 'aes128gcm',
        TTL: String(alert.ttl || 4 * 3600),
        Urgency: 'normal',
        Authorization: `vapid t=${token}, k=${key.publicKey}`,
      },
      body,
    });
    return { ok: answer.status >= 200 && answer.status < 300, gone: answer.status === 404 || answer.status === 410 };
  } catch {
    return { ok: false, gone: false };
  }
}
