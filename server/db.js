// Postgres access. One small connection pool per running instance, created on first use.
//
// The database comes from the Vercel dashboard (Storage → Neon Postgres, or any other Postgres from the
// Marketplace); Vercel then puts the connection string into an environment variable such as DATABASE_URL.
// Nothing about the database has to be set up by hand: the tables are created automatically (schema.js).

import pg from 'pg';

const { Pool, types } = pg;
types.setTypeParser(20, (v) => (v == null ? null : Number(v)));   // bigint → number (ids and millisecond times)

/** Which environment variable holds the Postgres connection string? Returns { name, url } or null. */
export function findDatabaseUrl(env) {
  let best = null;
  for (const [name, value] of Object.entries(env || {})) {
    if (typeof value !== 'string' || !/^postgres(ql)?:\/\//i.test(value.trim())) continue;
    const N = name.toUpperCase();
    let score = 10;
    if (N === 'DATABASE_URL') score = 100;
    else if (N === 'POSTGRES_URL') score = 90;
    else if (N.endsWith('_DATABASE_URL')) score = 80;          // a custom prefix chosen when connecting the database
    else if (N.endsWith('POSTGRES_URL')) score = 70;
    else if (/POOL/.test(N)) score = 60;
    if (/UNPOOLED|NON_POOLING|NO_POOL|DIRECT|NO_SSL/.test(N)) score -= 50;   // prefer the pooled connection
    if (!best || score > best.score) best = { name, url: value.trim(), score };
  }
  return best ? { name: best.name, url: best.url } : null;
}

const LOCAL_HOSTS = new Set(['localhost', '127.0.0.1', '::1', '[::1]']);
const TLS_VERIFY_ERRORS = new Set([
  'SELF_SIGNED_CERT_IN_CHAIN', 'DEPTH_ZERO_SELF_SIGNED_CERT', 'UNABLE_TO_VERIFY_LEAF_SIGNATURE',
  'UNABLE_TO_GET_ISSUER_CERT', 'UNABLE_TO_GET_ISSUER_CERT_LOCALLY', 'CERT_UNTRUSTED',
]);

/** Turn a postgres:// URL into node-postgres options. TLS is always on except for a database on this machine. */
export function poolConfig(url, relaxTls) {
  const u = new URL(url);
  const sslmode = (u.searchParams.get('sslmode') || '').toLowerCase();
  const local = LOCAL_HOSTS.has(u.hostname);
  let ssl;
  if (sslmode === 'disable' || (local && !sslmode)) ssl = false;
  else ssl = { rejectUnauthorized: !(relaxTls || sslmode === 'no-verify') };
  const cfg = {
    host: decodeURIComponent(u.hostname.replace(/^\[|\]$/g, '')),
    port: u.port ? Number(u.port) : 5432,
    user: decodeURIComponent(u.username),
    password: decodeURIComponent(u.password),
    database: decodeURIComponent(u.pathname.replace(/^\//, '')) || undefined,
    ssl,
    max: 5,
    idleTimeoutMillis: 5000,           // short: a paused serverless instance must not sit on open connections
    connectionTimeoutMillis: 10000,
    query_timeout: 20000,
    keepAlive: true,
    allowExitOnIdle: true,
  };
  const options = u.searchParams.get('options');
  if (options) cfg.options = options;
  return { cfg, strictTls: sslmode === 'verify-full' || sslmode === 'verify-ca' };
}

let state = null;   // { pool, source, relaxed, strictTls }

async function attachToVercel(pool) {
  // On Vercel this lets the platform close idle connections before it pauses the instance. Elsewhere it does nothing.
  if (!process.env.VERCEL) return;
  try {
    const mod = await import('@vercel/functions');
    if (typeof mod.attachDatabasePool === 'function') mod.attachDatabasePool(pool);
  } catch (err) { /* optional helper; the short idle timeout above already covers the important part */ }
}

function createPool(found, relaxTls) {
  const { cfg, strictTls } = poolConfig(found.url, relaxTls);
  const pool = new Pool(cfg);
  pool.on('error', (err) => { console.error('[db] idle connection error:', err && err.message); });
  attachToVercel(pool);
  state = { pool, source: found.name, relaxed: !!relaxTls, strictTls };
  return state;
}

export class NoDatabaseError extends Error {
  constructor() {
    super('This site is not connected to a database yet.');
    this.name = 'NoDatabaseError';
  }
}

function current() {
  if (state) return state;
  const found = findDatabaseUrl(process.env);
  if (!found) throw new NoDatabaseError();
  return createPool(found, false);
}

export function databaseSource() {
  const found = findDatabaseUrl(process.env);
  return found ? found.name : null;
}

const CONNECTION_CODES = new Set(['ECONNRESET', 'EPIPE', 'ETIMEDOUT', 'ECONNREFUSED', 'EAI_AGAIN', '57P01', '57P02', '57P03', '08000', '08001', '08003', '08006']);
export function isConnectionError(err) {
  if (!err) return false;
  if (CONNECTION_CODES.has(err.code)) return true;
  return /Connection terminated|connection timeout|Client has encountered a connection error|timeout exceeded when trying to connect|Connection ended unexpectedly/i.test(String(err.message || ''));
}
const isRetryableTx = (err) => !!err && (err.code === '40001' || err.code === '40P01');

/** Some providers present a certificate Node cannot verify. Keep the connection encrypted, drop the verification, and say so in the log. */
async function relaxTlsIfNeeded(err) {
  if (!state || state.relaxed || state.strictTls || !err || !TLS_VERIFY_ERRORS.has(err.code)) return false;
  console.warn('[db] the database certificate could not be verified (' + err.code + '); continuing with an encrypted but unverified connection');
  const old = state.pool;
  const found = findDatabaseUrl(process.env);
  createPool(found, true);
  old.end().catch(() => {});
  return true;
}

/**
 * Run one statement and return its rows. Every statement in this code base is written so that running it twice
 * has the same effect as running it once, which is what makes the single retry after a dropped connection safe.
 */
export async function q(text, params) {
  for (let attempt = 0; ; attempt++) {
    try {
      const res = await current().pool.query(text, params);
      return res.rows;
    } catch (err) {
      if (attempt === 0 && (await relaxTlsIfNeeded(err))) continue;
      if (attempt === 0 && isConnectionError(err)) continue;
      throw err;
    }
  }
}

/** Run several statements as one all-or-nothing transaction. `fn` gets a query function bound to the transaction. */
export async function tx(fn) {
  for (let attempt = 0; ; attempt++) {
    let client;
    try {
      client = await current().pool.connect();
    } catch (err) {
      if (attempt === 0 && (await relaxTlsIfNeeded(err))) continue;
      if (attempt === 0 && isConnectionError(err)) continue;
      throw err;
    }
    let broken = false;
    try {
      await client.query('BEGIN');
      const out = await fn(async (text, params) => (await client.query(text, params)).rows);
      await client.query('COMMIT');
      return out;
    } catch (err) {
      broken = isConnectionError(err);
      if (!broken) { try { await client.query('ROLLBACK'); } catch (e) { broken = true; } }
      if (attempt < 2 && isRetryableTx(err)) continue;      // deadlock / serialization failure: nothing was committed
      throw err;
    } finally {
      client.release(broken ? true : undefined);
    }
  }
}

/** Close the pool (tests and the local dev server). */
export async function closeDb() {
  const s = state;
  state = null;
  if (s) await s.pool.end().catch(() => {});
}
