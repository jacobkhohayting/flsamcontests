// Contests and their problems: loading (with a very short cache), the three formats, and who may see what.

import { q } from './db.js';
import { ready } from './schema.js';
import { now, str, int, bool, slug, fail } from './util.js';

export const FORMATS = {
  guts: { label: 'Guts round', team: true, multiRound: true },
  team: { label: 'Team round', team: true, multiRound: false },
  individual: { label: 'Individual round', team: false, multiRound: false },
};

export const GRACE_MS = 20000;            // answers are still accepted this long after time runs out (slow networks)
export const MAX_ANSWER_LENGTH = 200;
export const LIMITS = { rounds: 40, perRound: 60, questions: 60, minutes: 24 * 60 };

const TTL_MS = Number(process.env.CONTEST_CACHE_MS || 2000);
let contestCache = null;                  // { at, list }
const problemCache = new Map();           // contestId → { at, list }

export function clearContestCache(id) {
  contestCache = null;
  if (id) problemCache.delete(id); else problemCache.clear();
}

// ---------- options ----------
export function defaultOptions(format) {
  return {
    liveLeaderboard: format === 'guts',
    results: {
      // 'never' | 'auto' (as soon as the contest ends) | 'manual' (when the organizer publishes them)
      mode: format === 'guts' ? 'auto' : 'manual',
      ranking: true,             // show the ranking with total scores
      own: true,                 // each participant sees which of their own answers were right
      key: false,                // ...and the accepted answers and solutions
      audience: 'participants',  // 'participants' (logged-in people who took part) | 'public' (anyone with the link)
    },
    integrity: {
      monitor: true,             // record leaving the page, copy/paste, etc. (always disclosed to participants)
      fullscreen: false,         // ask participants to stay in fullscreen
      blockCopy: true,           // block copying / right-click / printing of problems
      hideOnBlur: false,         // hide the problems while the contest window is not the active window
      watermark: true,           // faint participant name behind the problems
      keyboardLock: false,       // in fullscreen, keep Alt+Tab etc. inside the page where the browser supports it
      shuffle: false,            // (team / individual rounds) each participant sees the problems in a different order
    },
  };
}

export function sanitizeOptions(input, format, base) {
  const d = base || defaultOptions(format);
  const i = input || {};
  const r = Object.assign({}, d.results, i.results || {});
  const g = Object.assign({}, d.integrity, i.integrity || {});
  const out = {
    liveLeaderboard: format === 'guts' ? bool(i.liveLeaderboard !== undefined ? i.liveLeaderboard : d.liveLeaderboard) : false,
    results: {
      mode: ['never', 'auto', 'manual'].includes(r.mode) ? r.mode : 'manual',
      ranking: bool(r.ranking),
      own: bool(r.own),
      key: bool(r.key),
      audience: r.audience === 'public' ? 'public' : 'participants',
    },
    integrity: {
      monitor: bool(g.monitor),
      fullscreen: bool(g.fullscreen),
      blockCopy: bool(g.blockCopy),
      hideOnBlur: bool(g.hideOnBlur),
      watermark: bool(g.watermark),
      keyboardLock: bool(g.keyboardLock),
      shuffle: format === 'guts' ? false : bool(g.shuffle),
    },
  };
  if (!out.integrity.fullscreen) out.integrity.keyboardLock = false;
  return out;
}

// ---------- loading ----------
function fromRow(r) {
  const format = FORMATS[r.format] ? r.format : 'guts';
  const startTime = r.start_time == null ? null : Number(r.start_time);
  const durationMinutes = r.duration_min;
  return {
    id: r.id,
    title: r.title,
    format,
    listed: r.listed,
    passcode: r.passcode || '',
    startTime,
    endTime: startTime == null ? null : startTime + durationMinutes * 60000,
    durationMinutes,
    rounds: FORMATS[format].multiRound ? r.rounds : 1,
    perRound: r.per_round,
    options: sanitizeOptions(r.options, format),
    rules: r.rules || '',
    resultsPublished: r.results_published,
    finalizedAt: r.finalized_at == null ? null : Number(r.finalized_at),
    createdAt: Number(r.created_at),
    updatedAt: Number(r.updated_at),
  };
}

export async function allContests(fresh) {
  if (!fresh && contestCache && now() - contestCache.at < TTL_MS) return contestCache.list;
  await ready();
  const rows = await q('SELECT * FROM contests ORDER BY start_time NULLS LAST, created_at, id');
  const list = rows.map(fromRow);
  contestCache = { at: now(), list };
  return list;
}

export async function findContest(id, fresh) {
  const key = slug(id);
  if (!key) return null;
  return (await allContests(fresh)).find((c) => c.id === key) || null;
}

export async function requireContest(id, fresh) {
  const c = await findContest(id, fresh);
  if (!c) throw fail('That contest does not exist (it may have been removed).', { gone: true });
  return c;
}

/**
 * The problems of a contest, without the image data (which can be large and is served separately):
 * [{ round, n, body, answers, points, solution, image: '' | 'data' | 'https://...', updatedAt }]
 */
export async function contestProblems(contestId, fresh) {
  const hit = problemCache.get(contestId);
  if (!fresh && hit && now() - hit.at < TTL_MS) return hit.list;
  const rows = await q(
    `SELECT round, n, body, answers, points, solution, updated_at,
            CASE WHEN image = '' THEN '' WHEN image LIKE 'data:%' THEN 'data' ELSE image END AS image
       FROM problems WHERE contest_id = $1 ORDER BY round, n`, [contestId]);
  const list = rows.map((r) => ({
    round: r.round, n: r.n, body: r.body, answers: r.answers, points: r.points, solution: r.solution,
    image: r.image, updatedAt: Number(r.updated_at),
  }));
  problemCache.set(contestId, { at: now(), list });
  return list;
}

/** The `perRound` problem slots of one round, in order; a slot the organizer has not filled in is blank. */
export function roundSlots(contest, problems, round) {
  const byN = new Map();
  problems.forEach((p) => { if (p.round === round) byN.set(p.n, p); });
  const out = [];
  for (let n = 1; n <= contest.perRound; n++) {
    out.push(byN.get(n) || { round, n, body: '', answers: '', points: 0, solution: '', image: '', updatedAt: 0 });
  }
  return out;
}

export function maxScore(contest, problems) {
  return problems.reduce((s, p) => s + (p.round <= contest.rounds && p.n <= contest.perRound ? p.points : 0), 0);
}

// ---------- time ----------
export function timeInfo(contest) {
  const serverTime = now();
  let state = 'unscheduled';
  if (contest.startTime != null) {
    state = serverTime < contest.startTime ? 'before' : serverTime < contest.endTime ? 'running' : 'ended';
  }
  return { serverTime, startTime: contest.startTime, endTime: contest.endTime, state };
}

/** Running, or within the short grace period after the end. */
export function acceptingAnswers(contest) {
  const t = now();
  return contest.startTime != null && t >= contest.startTime && t <= contest.endTime + GRACE_MS;
}

// ---------- visibility of results ----------
/**
 * What may be shown about a contest's scores right now.
 *   live:    the leaderboard is visible while the contest runs (guts rounds with the live leaderboard on)
 *   final:   the contest is over and the organizer's settings say results are out
 */
export function resultsPhase(contest) {
  const t = timeInfo(contest);
  const r = contest.options.results;
  const over = t.state === 'ended' && t.serverTime > contest.endTime + GRACE_MS;
  const released = over && (r.mode === 'auto' || (r.mode === 'manual' && contest.resultsPublished));
  return {
    live: !over && t.state !== 'unscheduled' && contest.format === 'guts' && contest.options.liveLeaderboard,
    final: released,
    over,
    ranking: released && r.ranking,
    own: released && r.own,
    key: released && r.own && r.key,
    audience: r.audience,
  };
}

/** What every visitor may know about a contest. Never includes problems, answers or the passcode. */
export function publicContest(c) {
  const phase = resultsPhase(c);
  return Object.assign({
    id: c.id,
    title: c.title,
    format: c.format,
    formatLabel: FORMATS[c.format].label,
    teamBased: FORMATS[c.format].team,
    hasPasscode: !!c.passcode,
    durationMinutes: c.durationMinutes,
    rounds: c.rounds,
    perRound: c.perRound,
    liveLeaderboard: c.format === 'guts' && c.options.liveLeaderboard,
    leaderboardNow: phase.live || phase.ranking,          // is there a ranking to look at right now?
    leaderboardPublic: c.options.results.audience === 'public',
    resultsMode: c.options.results.mode,
    resultsOut: phase.final,
    integrity: c.options.integrity,
    rules: c.rules,
  }, timeInfo(c));
}

// ---------- validation of what the organizer types ----------
export function sanitizeContestInput(i, existing) {
  const format = existing ? existing.format : (FORMATS[i.format] ? i.format : null);
  if (!format) throw fail('Choose a format: guts, team or individual.');
  const title = str(i.title !== undefined ? i.title : existing && existing.title, 100);
  if (!title) throw fail('Give the contest a title.');
  const multi = FORMATS[format].multiRound;
  const rounds = multi ? int(i.rounds !== undefined ? i.rounds : existing ? existing.rounds : 8, 8, 1, LIMITS.rounds) : 1;
  const perRound = int(i.perRound !== undefined ? i.perRound : existing ? existing.perRound : (multi ? 3 : 10), multi ? 3 : 10, 1, LIMITS.perRound);
  const durationMinutes = int(i.durationMinutes !== undefined ? i.durationMinutes : existing ? existing.durationMinutes : 60, 60, 1, LIMITS.minutes);
  let startTime = existing ? existing.startTime : null;
  if (i.startTime !== undefined) {
    if (i.startTime === null || i.startTime === '') startTime = null;
    else {
      const ms = typeof i.startTime === 'number' ? i.startTime : Date.parse(String(i.startTime));
      if (!Number.isFinite(ms)) throw fail('The start time is not a valid date and time.');
      startTime = Math.round(ms);
    }
  }
  return {
    title,
    format,
    listed: i.listed !== undefined ? bool(i.listed) : existing ? existing.listed : false,
    passcode: str(i.passcode !== undefined ? i.passcode : existing && existing.passcode, 60),
    startTime,
    durationMinutes,
    rounds,
    perRound,
    options: sanitizeOptions(i.options !== undefined ? i.options : existing && existing.options, format, existing ? existing.options : undefined),
    rules: str(i.rules !== undefined ? i.rules : existing && existing.rules, 20000),
  };
}
