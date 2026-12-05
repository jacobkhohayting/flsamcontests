// Test helper: every test file gets its own empty Postgres database on the local test server.
import pg from 'pg';

const ADMIN_URL = process.env.TEST_PG_ADMIN || 'postgres://contest@127.0.0.1:54329/postgres';
const dbName = 'ct_' + process.pid + '_' + Date.now().toString(36);

const adminClient = new pg.Client({ connectionString: ADMIN_URL });
await adminClient.connect();
await adminClient.query('CREATE DATABASE ' + dbName);
await adminClient.end();

process.env.DATABASE_URL = ADMIN_URL.replace(/\/postgres$/, '/' + dbName);
process.env.ADMIN_PASSWORD = 'admin-pass-123';
process.env.CONTEST_CACHE_MS = '0';

const core = await import('../server/core.js');
const util = await import('../server/util.js');
const db = await import('../server/db.js');

let ipCounter = 0;
export const handle = core.handle;
export const exportCsv = core.exportCsv;
export const setClock = (offsetMs) => util.__setClockOffset(offsetMs);
export const now = util.now;
export const q = db.q;

/** Call an action; by default each call comes from a different network address so rate limits don't interfere. */
export async function api(action, payload, ip) {
  return core.handle(Object.assign({ action }, payload || {}), { ip: ip || '10.0.' + ((++ipCounter >> 8) & 255) + '.' + (ipCounter & 255) });
}

export async function ok(action, payload, ip) {
  const r = await api(action, payload, ip);
  if (!r.ok) throw new Error(action + ' failed: ' + r.error);
  return r;
}

let adminToken = null;
export async function admin(action, payload) {
  if (!adminToken) adminToken = (await ok('admin.login', { password: 'admin-pass-123' })).adminToken;
  let r = await api(action, Object.assign({ adminToken }, payload || {}));
  if (!r.ok && r.auth && r.admin) {            // the admin login expired because a test moved the clock
    adminToken = (await ok('admin.login', { password: 'admin-pass-123' })).adminToken;
    r = await api(action, Object.assign({ adminToken }, payload || {}));
  }
  return r;
}
export async function adminOk(action, payload) {
  const r = await admin(action, payload);
  if (!r.ok) throw new Error(action + ' failed: ' + r.error);
  return r;
}

export async function openSignup() {
  await adminOk('admin.settings.save', { settings: { signup: 'open', requirePermission: false } });
}

/** Create an account and return { token, id }. */
export async function newUser(username, name) {
  const r = await ok('signup', { username, name: name || username, password: 'secret12', confirm: 'secret12', agree: true, permission: true });
  return { token: r.token, id: r.user.id, username };
}

/** Create a contest with simple numeric problems (answer to round r, problem n is r*10+n) and return its id. */
export async function newContest(data, startOffsetMs) {
  const d = Object.assign({ title: 'Test contest', format: 'guts', rounds: 3, perRound: 3, durationMinutes: 30, listed: true }, data || {});
  if (startOffsetMs !== undefined) d.startTime = now() + startOffsetMs;
  const r = await adminOk('admin.contest.save', { data: d });
  const c = (await adminOk('admin.contest.get', { contest: r.id })).contest;
  const problems = [];
  for (let round = 1; round <= c.rounds; round++) {
    for (let n = 1; n <= c.perRound; n++) {
      problems.push({ round, n, body: 'Problem ' + round + '.' + n + ': compute $' + round + ' \\times 10 + ' + n + '$', answers: String(round * 10 + n), points: round });
    }
  }
  await adminOk('admin.problems.import', { contest: r.id, problems });
  return r.id;
}

export async function cleanup() {
  await db.closeDb();
  const c = new pg.Client({ connectionString: ADMIN_URL });
  await c.connect();
  await c.query('DROP DATABASE IF EXISTS ' + dbName + ' WITH (FORCE)');
  await c.end();
}
