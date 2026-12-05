// The single entry point of the backend. The pages send { action: '...', ... } as JSON; this file routes the
// action, and turns problems into answers the pages can show ({ ok: false, error: '...' }).

import { ApiError, now } from './util.js';
import { NoDatabaseError, isConnectionError } from './db.js';
import { ready } from './schema.js';
import { getSettings } from './settings.js';
import { sameSecret, assertNotLimited, recordFailure, hashedIp } from './auth.js';
import * as accounts from './accounts.js';
import * as play from './play.js';
import * as admin from './admin.js';
import { maybePurge } from './integrity.js';
import { requireContest } from './contests.js';
import { buildTables, toCsv, TABLES } from './exports.js';

const ACTIONS = {
  // anyone
  status: async (p) => {
    const out = await play.status(p);
    try { await maybePurge(getSettings); } catch (err) { console.error('[purge]', err && err.message); }
    return out;
  },
  signup: accounts.signup,
  login: accounts.login,
  leaderboard: play.leaderboard,
  // logged-in participants
  me: play.me,
  'profile.update': accounts.updateProfile,
  'team.create': accounts.createTeam,
  'team.join': accounts.joinTeam,
  'team.leave': accounts.leaveTeam,
  'team.rename': accounts.renameTeam,
  'team.kick': accounts.kickFromTeam,
  'team.newCode': accounts.refreshTeamCode,
  enter: play.enterContest,
  state: play.contestState,
  draft: play.draftSync,
  submit: play.submitRound,
  results: play.myResults,
  // organizers
  'admin.login': admin.adminLogin,
  'admin.overview': admin.adminOverview,
  'admin.contest.get': admin.contestGet,
  'admin.contest.save': admin.contestSave,
  'admin.contest.delete': admin.contestDelete,
  'admin.contest.duplicate': admin.contestDuplicate,
  'admin.contest.reset': admin.contestReset,
  'admin.problem.save': admin.problemSave,
  'admin.problems.import': admin.problemsImport,
  'admin.grade': admin.gradeCheck,
  'admin.asy': admin.asyCompile,
  'admin.scores': admin.contestScores,
  'admin.entry': admin.entryDetail,
  'admin.entry.delete': admin.entryDelete,
  'admin.override': admin.submissionOverride,
  'admin.regrade': admin.regrade,
  'admin.submission.delete': admin.submissionDelete,
  'admin.publish': admin.publishResults,
  'admin.integrity': admin.integrity,
  'admin.people': admin.peopleList,
  'admin.users.create': admin.usersCreate,
  'admin.user.update': admin.userUpdate,
  'admin.user.delete': admin.userDelete,
  'admin.team.create': admin.teamCreate,
  'admin.team.update': admin.teamUpdate,
  'admin.team.delete': admin.teamDelete,
  'admin.settings.save': admin.settingsSave,
  'admin.export': admin.exportTables,
  'admin.purge': admin.purgeNow,
  'admin.deleteAll': admin.deleteAllPeople,
};

const NO_DB_MESSAGE = 'This site is not connected to a database yet. In Vercel, open the project → Storage → ' +
  'Create Database → Neon (Postgres), connect it to this project, then redeploy.';

export function errorResponse(err, action) {
  if (err instanceof ApiError) return Object.assign({ ok: false, error: err.message }, err.flags);
  if (err instanceof NoDatabaseError) return { ok: false, setup: 'database', error: NO_DB_MESSAGE };
  if (isConnectionError(err)) {
    console.error('[db] connection problem during', action, '-', err && err.message);
    return { ok: false, retry: true, error: 'The database could not be reached. Please try again in a moment.' };
  }
  if (err && typeof err.code === 'string' && /^22/.test(err.code)) {
    // The database refused a value (wrong type, out of range). The request was malformed; nothing was changed.
    console.error('[bad value]', action, err.message);
    return { ok: false, badValue: true, error: 'That request contained a value the server could not use.' };
  }
  console.error('[error]', action, err);
  return { ok: false, error: 'Something went wrong on the server. Please try again; if it keeps happening, tell the organizers.' };
}

/** Handle one request. `p` is the parsed JSON body, `ctx` carries the caller's network address. */
export async function handle(p, ctx) {
  const action = String((p && p.action) || '');
  const fn = Object.prototype.hasOwnProperty.call(ACTIONS, action) ? ACTIONS[action] : null;
  if (!fn) return { ok: false, error: 'Unknown action: ' + action.slice(0, 40) };
  try {
    const out = await fn(p, ctx || {});
    if (out && typeof out === 'object' && out.serverTime === undefined) out.serverTime = now();
    return out;
  } catch (err) {
    const out = errorResponse(err, action);
    out.serverTime = now();
    return out;
  }
}

/**
 * Read-only results for spreadsheets, protected by the secret "spreadsheet key" from the admin settings:
 *   GET ?export=<table>&contest=<id>&key=<secret>[&tz=Area/City]              one table as CSV, for =IMPORTDATA()
 *   GET ?export=all&format=json&contest=<id>&key=<secret>[&tz=Area/City]      every table as JSON, for the Apps Script importer
 */
export async function exportCsv(params, ctx) {
  const table = String(params.get('export') || '');
  const asJson = params.get('format') === 'json';
  try {
    await ready();
    const ipKey = 'export:' + (await hashedIp(ctx.ip));
    await assertNotLimited(ipKey, 30, 'Too many requests with a wrong key.');
    const settings = await getSettings();
    const key = String(params.get('key') || '');
    if (!settings.exportKey || !key || !sameSecret(key, settings.exportKey)) {
      await recordFailure(ipKey, 10 * 60 * 1000);
      return { status: 403, text: 'This link is not valid (the spreadsheet key was changed or switched off).\r\n' };
    }
    const all = table === 'all' && asJson;
    if (!all && !TABLES.includes(table)) return { status: 404, text: 'Unknown table. Use one of: ' + TABLES.join(', ') + '\r\n' };
    const contest = await requireContest(params.get('contest'), true);
    await play.finalizeIfDue(contest);
    const out = await buildTables(contest, { tz: params.get('tz') || 'UTC', tables: all ? undefined : [table] });
    if (asJson) return { status: 200, json: true, text: JSON.stringify(out) };
    return { status: 200, text: toCsv(out.tables[table]) };
  } catch (err) {
    const e = errorResponse(err, 'export');
    return { status: e.limited ? 429 : 400, text: e.error + '\r\n' };
  }
}

export { ACTIONS };
