// Book Us: ids, signed values (sessions, OAuth state) and encryption for saved calendar access.
// Everything is derived from one secret: BOOKUS_SECRET if set in Netlify, otherwise one made once and kept in Blobs (store.mjs appSecret).
import { createHash, createHmac, createCipheriv, createDecipheriv, randomBytes, timingSafeEqual } from 'node:crypto';

export const b64url = (buf) => Buffer.from(buf).toString('base64url');
export const randomId = (bytes = 12) => b64url(randomBytes(bytes));
export const hashKey = (s) => createHash('sha256').update(String(s).toLowerCase()).digest('hex').slice(0, 32);

function subKey(secret, purpose) {
  if (!secret || secret.length < 32) {
    const err = new Error('BOOKUS_SECRET must be at least 32 characters');
    err.code = 'NOT_CONFIGURED';
    err.missing = ['BOOKUS_SECRET'];
    throw err;
  }
  return createHmac('sha256', secret).update(`bookus:${purpose}`).digest();
}

/** JSON payload -> "payload.signature" (tamper-proof, not secret). */
export function sign(secret, payload) {
  const body = b64url(JSON.stringify(payload));
  const mac = b64url(createHmac('sha256', subKey(secret, 'sign')).update(body).digest());
  return `${body}.${mac}`;
}

/** Returns the payload, or null if the signature is wrong or `exp` (ms) has passed. */
export function verify(secret, token, now = Date.now()) {
  if (typeof token !== 'string' || !token.includes('.')) return null;
  const [body, mac] = token.split('.');
  const want = createHmac('sha256', subKey(secret, 'sign')).update(body).digest();
  const got = Buffer.from(mac || '', 'base64url');
  if (got.length !== want.length || !timingSafeEqual(got, want)) return null;
  try {
    const payload = JSON.parse(Buffer.from(body, 'base64url').toString('utf8'));
    if (payload.exp && now > payload.exp) return null;
    return payload;
  } catch {
    return null;
  }
}

/** AES-256-GCM. Used for Google refresh tokens and private calendar links. */
export function encrypt(secret, text) {
  const iv = randomBytes(12);
  const c = createCipheriv('aes-256-gcm', subKey(secret, 'encrypt'), iv);
  const enc = Buffer.concat([c.update(String(text), 'utf8'), c.final()]);
  return `v1.${b64url(iv)}.${b64url(c.getAuthTag())}.${b64url(enc)}`;
}

export function decrypt(secret, blob) {
  const [v, iv, tag, enc] = String(blob).split('.');
  if (v !== 'v1') throw new Error('Unknown encryption version');
  const d = createDecipheriv('aes-256-gcm', subKey(secret, 'encrypt'), Buffer.from(iv, 'base64url'));
  d.setAuthTag(Buffer.from(tag, 'base64url'));
  return Buffer.concat([d.update(Buffer.from(enc, 'base64url')), d.final()]).toString('utf8');
}

export function safeEqual(a, b) {
  const x = Buffer.from(String(a ?? ''));
  const y = Buffer.from(String(b ?? ''));
  return x.length === y.length && timingSafeEqual(x, y);
}
