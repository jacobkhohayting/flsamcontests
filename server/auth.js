// Passwords, login tokens and rate limiting.

import { scrypt, randomBytes, timingSafeEqual, createHmac, createHash } from 'node:crypto';
import { q } from './db.js';
import { getSecret } from './settings.js';
import { now, fail, authFail } from './util.js';

// ---------- passwords ----------
// Stored as scrypt hashes; nobody (including the organizers) can read a password back.
const SCRYPT = { N: 16384, r: 8, p: 1, keylen: 32 };

function scryptAsync(password, salt, opts) {
  return new Promise((resolve, reject) => {
    scrypt(password, salt, opts.keylen, { N: opts.N, r: opts.r, p: opts.p }, (err, key) => (err ? reject(err) : resolve(key)));
  });
}

export async function hashPassword(password) {
  const salt = randomBytes(16);
  const key = await scryptAsync(String(password), salt, SCRYPT);
  return ['scrypt', SCRYPT.N, SCRYPT.r, SCRYPT.p, salt.toString('base64'), key.toString('base64')].join('$');
}

export async function verifyPassword(password, stored) {
  const parts = String(stored || '').split('$');
  if (parts.length !== 6 || parts[0] !== 'scrypt') return false;
  const [, N, r, p, saltB64, keyB64] = parts;
  const expected = Buffer.from(keyB64, 'base64');
  if (!expected.length) return false;
  let key;
  try {
    key = await scryptAsync(String(password), Buffer.from(saltB64, 'base64'), { N: Number(N), r: Number(r), p: Number(p), keylen: expected.length });
  } catch (err) {
    return false;
  }
  return key.length === expected.length && timingSafeEqual(key, expected);
}

/** Constant-time comparison of two strings of any length. */
export function sameSecret(a, b) {
  const ha = createHash('sha256').update(String(a)).digest();
  const hb = createHash('sha256').update(String(b)).digest();
  return timingSafeEqual(ha, hb);
}

// ---------- signed tokens ----------
const b64u = (buf) => Buffer.from(buf).toString('base64url');

async function sign(data) {
  return createHmac('sha256', await getSecret()).update(data).digest('base64url');
}

/** payload is a small object; `ttlMs` is how long the token stays valid. */
export async function makeToken(payload, ttlMs) {
  const body = b64u(JSON.stringify(Object.assign({}, payload, { e: now() + ttlMs })));
  return body + '.' + (await sign(body));
}

/** Like makeToken, but expiring at a fixed moment: the same payload and moment always give the same token (cache-friendly links). */
export async function makeTokenUntil(payload, untilMs) {
  const body = b64u(JSON.stringify(Object.assign({}, payload, { e: Math.round(untilMs) })));
  return body + '.' + (await sign(body));
}

/** Returns the payload of a valid, unexpired token of the given type, or null. */
export async function readToken(token, type) {
  const t = String(token || '');
  const dot = t.indexOf('.');
  if (dot <= 0 || t.length > 2000) return null;
  const body = t.slice(0, dot);
  const mac = t.slice(dot + 1);
  const expected = await sign(body);
  const a = Buffer.from(mac);
  const b = Buffer.from(expected);
  if (a.length !== b.length || !timingSafeEqual(a, b)) return null;
  let payload;
  try { payload = JSON.parse(Buffer.from(body, 'base64url').toString('utf8')); } catch (err) { return null; }
  if (!payload || payload.t !== type || !(payload.e > now())) return null;
  return payload;
}

export const USER_TOKEN_MS = 14 * 24 * 3600 * 1000;
export const ADMIN_TOKEN_MS = 12 * 3600 * 1000;

// ---------- the admin password ----------
// Set as the ADMIN_PASSWORD environment variable in the Vercel project. It never touches the database or the code.
export function adminPassword() {
  return String(process.env.ADMIN_PASSWORD || '').trim();
}

function adminFingerprint() {
  // Changing the password signs every organizer out.
  return createHash('sha256').update('admin:' + adminPassword()).digest('base64url').slice(0, 16);
}

export async function makeAdminToken() {
  return makeToken({ t: 'a', h: adminFingerprint() }, ADMIN_TOKEN_MS);
}

export async function requireAdmin(p) {
  if (!adminPassword()) {
    throw authFail('No admin password has been set yet. In Vercel, open the project → Settings → Environment Variables, add ADMIN_PASSWORD, then redeploy.', { setup: 'password' });
  }
  const payload = await readToken(p && p.adminToken, 'a');
  if (!payload || payload.h !== adminFingerprint()) throw authFail('Please log in to the admin page again.', { admin: true });
  return true;
}

// ---------- rate limiting ----------
// Counts failed attempts per key (an account name, or a hashed network address). Nothing here identifies a person:
// addresses are stored only as a keyed hash and the rows are deleted when their window ends.
export async function hashedIp(ip) {
  if (!ip) return 'unknown';
  return createHmac('sha256', await getSecret()).update('ip:' + ip).digest('base64url').slice(0, 16);
}

export async function assertNotLimited(key, limit, message) {
  const rows = await q('SELECT count, reset_at FROM rate_limits WHERE key = $1', [key]);
  if (rows.length && rows[0].reset_at > now() && rows[0].count >= limit) {
    const mins = Math.max(1, Math.ceil((rows[0].reset_at - now()) / 60000));
    throw fail((message || 'Too many attempts.') + ' Try again in ' + mins + ' minute' + (mins === 1 ? '' : 's') + '.', { limited: true });
  }
}

export async function recordFailure(key, windowMs) {
  const t = now();
  await q(
    `INSERT INTO rate_limits (key, count, reset_at) VALUES ($1, 1, $2)
     ON CONFLICT (key) DO UPDATE SET
       count = CASE WHEN rate_limits.reset_at <= $3 THEN 1 ELSE rate_limits.count + 1 END,
       reset_at = CASE WHEN rate_limits.reset_at <= $3 THEN $2 ELSE rate_limits.reset_at END`,
    [key, t + windowMs, t]);
}

export async function clearFailures(key) {
  await q('DELETE FROM rate_limits WHERE key = $1', [key]);
}

export async function pruneRateLimits() {
  await q('DELETE FROM rate_limits WHERE reset_at <= $1', [now()]);
}
