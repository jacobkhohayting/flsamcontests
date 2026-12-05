// Small shared helpers for the backend.

/** An error whose message is safe to show to the person using the site. */
export class ApiError extends Error {
  constructor(message, flags) {
    super(message);
    this.name = 'ApiError';
    this.flags = flags || {};
  }
}

export const fail = (message, flags) => new ApiError(message, flags);
/** The caller is not (or no longer) logged in / allowed. The pages react by showing the login form. */
export const authFail = (message, flags) => new ApiError(message, Object.assign({ auth: true }, flags));

// The clock is a function so the tests can move time; in production the offset is always 0.
let clockOffset = 0;
export const now = () => Date.now() + clockOffset;
export function __setClockOffset(ms) { clockOffset = Number(ms) || 0; }

/** Trimmed text; never null. */
export function str(v, max) {
  let s = v == null ? '' : String(v);
  s = s.replace(/\u0000/g, '').trim();
  return max ? s.slice(0, max) : s;
}

/** Text where inner whitespace matters less than the content: trimmed, single spaces, NFC. */
export function cleanName(v, max) {
  return str(v, 400).normalize('NFC').replace(/\s+/g, ' ').slice(0, max || 60);
}

/** Key used to decide whether two names are "the same" (case, accents typed two ways, spacing). */
export function nameKey(v) {
  return cleanName(v, 200).toLowerCase();
}

const INT_MAX = 2147483647;
/** A whole number from anything; never outside what the database's integer columns can hold. */
export function int(v, def, min, max) {
  let n = typeof v === 'number' || typeof v === 'string' ? Math.floor(Number(v)) : NaN;
  if (typeof v === 'string' && !v.trim()) n = NaN;
  if (!Number.isFinite(n)) n = def;
  const lo = min != null ? min : -INT_MAX;
  const hi = max != null ? max : INT_MAX;
  if (n < lo) n = lo;
  if (n > hi) n = hi;
  return n;
}

export const bool = (v) => v === true || v === 'true' || v === 1 || v === '1';

/** Contest ids are short slugs used in links: lowercase letters, digits and dashes. */
export function slug(v) {
  return str(v, 200).toLowerCase().normalize('NFKD').replace(/[̀-ͯ]/g, '')
    .replace(/[^a-z0-9]+/g, '-').replace(/^-+|-+$/g, '').slice(0, 40);
}

export function pick(obj, keys) {
  const out = {};
  keys.forEach((k) => { if (obj[k] !== undefined) out[k] = obj[k]; });
  return out;
}

const CODE_ALPHABET = 'ABCDEFGHJKMNPQRSTUVWXYZ23456789';   // no 0/O, 1/I/L: easy to read aloud and type
export function randomCode(len, randomBytes) {
  const bytes = randomBytes(len * 2);
  let out = '';
  for (let i = 0; i < bytes.length && out.length < len; i++) {
    const b = bytes[i];
    if (b < 248) out += CODE_ALPHABET[b % CODE_ALPHABET.length];   // 248 = 8 * 31: no modulo bias
  }
  return out.length === len ? out : randomCode(len, randomBytes);
}

/** Deterministic shuffle of 0..n-1 from a numeric seed (same seed, same order). */
export function seededOrder(n, seed) {
  let s = (seed >>> 0) || 1;
  const rnd = () => {              // mulberry32
    s = (s + 0x6D2B79F5) >>> 0;
    let t = s;
    t = Math.imul(t ^ (t >>> 15), t | 1);
    t ^= t + Math.imul(t ^ (t >>> 7), t | 61);
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
  const a = Array.from({ length: n }, (_, i) => i);
  for (let i = n - 1; i > 0; i--) {
    const j = Math.floor(rnd() * (i + 1));
    [a[i], a[j]] = [a[j], a[i]];
  }
  return a;
}
