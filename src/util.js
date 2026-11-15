import { b64urlEncode } from './webpush.js';

export const json = (data, status = 200) =>
  new Response(JSON.stringify(data), {
    status,
    headers: { 'Content-Type': 'application/json; charset=utf-8', 'Cache-Control': 'no-store' },
  });
export const err = (message, status) => json({ error: message }, status);

export const randomId = (bytes = 12) => b64urlEncode(crypto.getRandomValues(new Uint8Array(bytes)));

export function randomDigits(n) {
  const a = crypto.getRandomValues(new Uint32Array(n));
  return Array.from(a, (x) => String(x % 10)).join('');
}

export async function sha256(text) {
  return b64urlEncode(await crypto.subtle.digest('SHA-256', new TextEncoder().encode(text)));
}

/** Short HMAC token, used for the rotating join QR code. */
export async function hmacToken(secret, message, length = 10) {
  const key = await crypto.subtle.importKey('raw', new TextEncoder().encode(secret), { name: 'HMAC', hash: 'SHA-256' }, false, ['sign']);
  const sig = await crypto.subtle.sign('HMAC', key, new TextEncoder().encode(message));
  return b64urlEncode(sig).slice(0, length);
}

export function safeEqual(a, b) {
  if (typeof a !== 'string' || typeof b !== 'string' || a.length !== b.length) return false;
  let diff = 0;
  for (let i = 0; i < a.length; i++) diff |= a.charCodeAt(i) ^ b.charCodeAt(i);
  return diff === 0;
}

export async function readJson(request) {
  if (request.method !== 'POST') return {};
  return request.json().catch(() => ({}));
}

/** Salted PIN hash storage + lockout after repeated failures. */
export class PinGuard {
  constructor() {
    this.fails = 0;
    this.until = 0;
  }
  async check(pin, { envPin, auth }) {
    const now = Date.now();
    if (now < this.until) return 'locked';
    let ok = false;
    if (envPin) ok = safeEqual(pin || '', envPin);
    else if (auth) ok = safeEqual(await sha256(auth.salt + (pin || '')), auth.hash);
    if (ok) {
      this.fails = 0;
      return 'ok';
    }
    if (++this.fails >= 5) {
      this.fails = 0;
      this.until = now + 60_000;
    }
    return 'bad';
  }
  static async make(pin) {
    const salt = randomId();
    return { salt, hash: await sha256(salt + pin) };
  }
}

export const validPin = (pin) => typeof pin === 'string' && pin.length >= 4 && pin.length <= 64;

export function pinError(result) {
  if (result === 'locked') return err('密碼錯誤太多次，請 1 分鐘後再試', 429);
  return err('密碼錯誤', 401);
}

export const SLUG_RE = /^[a-z0-9](?:[a-z0-9-]{0,28}[a-z0-9])?$/;
export const RESERVED_SLUGS = new Set(['main', 'platform', 'api', 'admin', 'b']);
