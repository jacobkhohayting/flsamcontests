// Everything a participant does: entering a contest, seeing the current problems, typing answers (kept in sync
// between a team's devices), submitting, and looking at the leaderboard and results.
//
// What the server enforces, whatever the pages do:
//   - Problems are only ever sent for the round a participant is on, and only while the contest is running
//     (server clock, not the participant's).
//   - A round can be submitted exactly once. In a guts round the next round opens only after that.
//   - While a contest runs, nobody is told which answers were right. Scores appear only where the organizer
//     switched them on (the live guts leaderboard, results after the contest).
//   - If nobody presses Submit before time runs out, the answers typed so far are graded automatically.

import { q, tx } from './db.js';
import { getSettings, publicSettings } from './settings.js';
import { makeTokenUntil, readToken, assertNotLimited, recordFailure, sameSecret } from './auth.js';
import { requireUser, optionalUser, teamView, publicUser } from './accounts.js';
import {
  FORMATS, GRACE_MS, MAX_ANSWER_LENGTH, allContests, requireContest, contestProblems, roundSlots,
  timeInfo, acceptingAnswers, resultsPhase, publicContest, maxScore, clearContestCache,
} from './contests.js';
import { isCorrect } from './grading.js';
import { now, str, fail, seededOrder } from './util.js';
import { recordPresence, recordEvents } from './integrity.js';

const HOUR = 3600 * 1000;

// ---------- entries ----------
/**
 * The entry this person plays in: their team's entry (guts / team rounds) or their own (individual rounds).
 * Returns { entry, member } where `member` says whether this person has entered (passcode + rules) themselves.
 */
export async function findPlayEntry(contest, user, run) {
  const exec = run || q;
  const teamBased = FORMATS[contest.format].team;
  if (teamBased && !user.team_id) return { entry: null, member: false, needTeam: true };
  const rows = await exec(
    `SELECT e.id, e.team_id, e.user_id, e.label, (m.user_id IS NOT NULL) AS member,
            COALESCE((SELECT max(s.round) FROM submissions s WHERE s.entry_id = e.id), 0) AS max_round
       FROM entries e
       LEFT JOIN entry_members m ON m.entry_id = e.id AND m.user_id = $2
      WHERE e.contest_id = $1 AND ` + (teamBased ? 'e.team_id = $3' : 'e.user_id = $3'),
    [contest.id, user.id, teamBased ? user.team_id : user.id]);
  if (!rows.length) return { entry: null, member: false };
  return { entry: rows[0], member: rows[0].member };
}

/** Any entry of this contest that this person took part in (also with a team they have since left). */
export async function findMemberEntry(contest, user) {
  const rows = await q(
    `SELECT e.id, e.team_id, e.user_id, e.label FROM entries e
       JOIN entry_members m ON m.entry_id = e.id AND m.user_id = $2
      WHERE e.contest_id = $1
      ORDER BY (e.team_id IS NOT DISTINCT FROM $3) DESC, e.id LIMIT 1`,
    [contest.id, user.id, user.team_id]);
  return rows[0] || null;
}

async function requirePlayEntry(contest, user) {
  const found = await findPlayEntry(contest, user);
  if (found.needTeam) throw fail('This is a team contest. Create a team or join one first.', { needTeam: true, needEnter: true });
  if (!found.entry || !found.member) throw fail('You have not entered this contest yet.', { needEnter: true });
  return found.entry;
}

// ---------- drafts: typed-but-unsubmitted answers ----------
export async function draftFor(entryId, round, K, run) {
  const out = { round, answers: [], stamps: [], devices: [] };
  for (let i = 0; i < K; i++) { out.answers.push(''); out.stamps.push(0); out.devices.push(''); }
  const rows = await (run || q)('SELECT n, value, stamp, device FROM drafts WHERE entry_id = $1 AND round = $2', [entryId, round]);
  rows.forEach((r) => {
    if (r.n >= 0 && r.n < K) { out.answers[r.n] = r.value; out.stamps[r.n] = Number(r.stamp) || 0; out.devices[r.n] = r.device; }
  });
  return out;
}

/** Reads p.changes into [{ i, text, t }] for valid positions. Each entry is { v: "text", t: ms-when-typed } or just the text. */
function parseDraftChanges(raw, K) {
  if (!raw || typeof raw !== 'object') return [];
  const out = [];
  Object.keys(raw).slice(0, 200).forEach((k) => {
    const i = Number(k);
    if (!Number.isInteger(i) || i < 0 || i >= K) return;
    const e = raw[k];
    const isObj = e && typeof e === 'object';
    const text = str(isObj ? e.v : e, 2000).slice(0, MAX_ANSWER_LENGTH).trim();
    const t = isObj ? Number(e.t) : NaN;
    out.push({ i, text, t: Number.isFinite(t) && t > 0 ? Math.round(t) : null });
  });
  return out;
}

/**
 * Stores changed answers. Each answer keeps the time it was typed ("stamp", never later than now); an edit that is
 * OLDER than the stored one (typed on a device that was offline while a teammate kept going) is not applied.
 * Two people editing different problems never collide; each statement touches one answer and is atomic.
 */
async function writeDraft(entryId, round, changes, device, userId) {
  const t = now();
  for (const c of changes) {
    const stamp = c.t == null ? t : Math.min(c.t, t);
    await q(
      `INSERT INTO drafts (entry_id, round, n, value, stamp, device, user_id) VALUES ($1, $2, $3, $4, $5, $6, $7)
       ON CONFLICT (entry_id, round, n) DO UPDATE
         SET value = EXCLUDED.value, stamp = EXCLUDED.stamp, device = EXCLUDED.device, user_id = EXCLUDED.user_id
       WHERE drafts.stamp <= EXCLUDED.stamp AND drafts.value IS DISTINCT FROM EXCLUDED.value`,
      [entryId, round, c.i, c.text, stamp, device, userId]);
  }
}

const cleanDevice = (v) => String(v == null ? '' : v).replace(/[^\w-]/g, '').slice(0, 24);

// ---------- problem images ----------
// Figures are stored in the database and handed out through short signed links, so a problem's picture
// cannot be fetched before the problem itself has been released.
export async function imageLink(contest, slot, until) {
  if (!slot.image) return '';
  if (slot.image !== 'data') return slot.image;                       // an image hosted elsewhere
  const token = await makeTokenUntil({ t: 'i', c: contest.id, r: slot.round, n: slot.n, v: slot.updatedAt }, until);
  return '/api/contest?img=' + encodeURIComponent(token);
}

/** GET /api/contest?img=<token> → { type, bytes } or null. */
export async function loadImage(token) {
  const p = await readToken(token, 'i');
  if (!p) return null;
  const rows = await q('SELECT image FROM problems WHERE contest_id = $1 AND round = $2 AND n = $3', [String(p.c), Number(p.r), Number(p.n)]);
  if (!rows.length) return null;
  const m = /^data:([a-z0-9.+\/-]+)(;charset=[^;,]+)?(;base64)?,/i.exec(rows[0].image);
  if (!m) return null;
  const type = m[1].toLowerCase();
  if (!/^image\/(png|jpeg|gif|webp|svg\+xml)$/.test(type)) return null;
  const data = rows[0].image.slice(m[0].length);
  const bytes = m[3] ? Buffer.from(data, 'base64') : Buffer.from(decodeURIComponent(data), 'utf8');
  return { type, bytes };
}

// ---------- state ----------
async function whoIs(contest, entry, user) {
  if (entry.team_id) {
    const rows = await q(
      `SELECT t.name, COALESCE(array_agg(u.name ORDER BY u.name) FILTER (WHERE u.id IS NOT NULL), '{}') AS members
         FROM teams t LEFT JOIN users u ON u.team_id = t.id WHERE t.id = $1 GROUP BY t.id`, [entry.team_id]);
    return { kind: 'team', name: rows.length ? rows[0].name : entry.label, members: rows.length ? rows[0].members : [], you: user.name };
  }
  return { kind: 'user', name: user.name, members: [], you: user.name };
}

function shuffleOrder(contest, entry, round) {
  if (!contest.options.integrity.shuffle || contest.format === 'guts') return null;
  return seededOrder(contest.perRound, (Number(entry.id) * 7919 + round * 104729 + contest.createdAt) >>> 0);
}

/** Where this entry is in the contest, plus the current round's problems while the contest is running. */
async function buildState(contest, user, entry) {
  await finalizeIfDue(contest);
  const t = timeInfo(contest);
  const rows = await q('SELECT round FROM submissions WHERE entry_id = $1 ORDER BY round', [entry.id]);
  const submittedRounds = rows.map((r) => r.round);
  const currentRound = (submittedRounds.length ? submittedRounds[submittedRounds.length - 1] : 0) + 1;
  const finished = currentRound > contest.rounds;
  const res = Object.assign({
    ok: true,
    contest: publicContest(contest),
    who: await whoIs(contest, entry, user),
    currentRound,
    submittedRounds,
    finished,
  }, t);
  if (t.state === 'running' && !finished) {
    const problems = await contestProblems(contest.id);
    const until = contest.endTime + 24 * HOUR;
    res.problems = [];
    for (const slot of roundSlots(contest, problems, currentRound)) {
      res.problems.push({ n: slot.n, text: slot.body, points: slot.points, image: await imageLink(contest, slot, until) });
    }
    res.order = shuffleOrder(contest, entry, currentRound);
    res.draft = await draftFor(entry.id, currentRound, contest.perRound);
  }
  return res;
}

// ---------- actions ----------
/** Public: the site's name and settings a visitor needs, plus the list of open contests. No problems. */
export async function status() {
  const settings = await getSettings();
  const contests = (await allContests()).filter((c) => c.listed);
  return { ok: true, serverTime: now(), site: publicSettings(settings), contests: contests.map(publicContest) };
}

/** The logged-in person's home page: account, team, and where they stand in each contest. */
export async function me(p) {
  const user = await requireUser(p);
  const settings = await getSettings();
  const t = now();
  if (!user.last_seen || t - Number(user.last_seen) > HOUR) await q('UPDATE users SET last_seen = $1 WHERE id = $2', [t, user.id]);
  const contests = (await allContests()).filter((c) => c.listed);
  const entries = await q(
    `SELECT e.id, e.contest_id, e.team_id, e.user_id, (m.user_id IS NOT NULL) AS member,
            COALESCE((SELECT max(s.round) FROM submissions s WHERE s.entry_id = e.id), 0) AS max_round
       FROM entries e LEFT JOIN entry_members m ON m.entry_id = e.id AND m.user_id = $1
      WHERE e.user_id = $1 OR e.team_id = $2 OR m.user_id IS NOT NULL`, [user.id, user.team_id]);
  const list = contests.map((c) => {
    const teamBased = FORMATS[c.format].team;
    const mine = entries.filter((e) => e.contest_id === c.id);
    const play = mine.find((e) => (teamBased ? e.team_id === user.team_id && user.team_id != null : e.user_id === user.id)) || null;
    const any = play && play.member ? play : mine.find((e) => e.member) || null;
    const phase = resultsPhase(c);
    return Object.assign(publicContest(c), {
      my: {
        needTeam: teamBased && !user.team_id,
        entered: !!(play && play.member),
        teamEntered: !!play,                               // a teammate has already entered for the team
        tookPart: !!any,
        currentRound: play ? play.max_round + 1 : 1,
        finished: !!play && play.max_round >= c.rounds,
        resultsOwn: !!any && phase.own,
      },
    });
  });
  return {
    ok: true,
    serverTime: t,
    site: publicSettings(settings),
    user: publicUser(user),
    team: await teamView(user.team_id, user.id),
    contests: list,
  };
}

/** Enter a contest: checks the passcode (if any) and records that this person agreed to the rules. */
export async function enterContest(p) {
  const user = await requireUser(p);
  const contest = await requireContest(p.contest);
  if (!contest.listed) throw fail('This contest is not open.');
  const teamBased = FORMATS[contest.format].team;
  if (teamBased && !user.team_id) {
    throw fail('This is a team contest. Create a team or join one first (on your home page).', { needTeam: true });
  }
  let found = await findPlayEntry(contest, user);
  if (!found.entry || !found.member) {
    const t = timeInfo(contest);
    if (t.state === 'ended') throw fail('This contest has ended, so it can no longer be entered.');
    if (contest.passcode) {
      const key = 'passcode:' + contest.id + ':' + user.id;
      await assertNotLimited(key, 12, 'Too many wrong passcodes.');
      const given = str(p.passcode, 80).toLowerCase();
      if (!given) throw fail('Please enter the contest passcode.', { needPasscode: true });
      if (!sameSecret(given, contest.passcode.toLowerCase())) {
        await recordFailure(key, 10 * 60 * 1000);
        throw fail('That contest passcode is not right.', { needPasscode: true });
      }
    }
    if (p.pledge !== true) throw fail('Please tick the box to agree to the rules.', { needPledge: true });
    const tNow = now();
    await tx(async (run) => {
      if (teamBased) {
        const team = await run('SELECT name FROM teams WHERE id = $1', [user.team_id]);
        if (!team.length) throw fail('Your team no longer exists. Create or join a team first.', { needTeam: true });
        await run(
          `INSERT INTO entries (contest_id, team_id, label, created_at) VALUES ($1, $2, $3, $4)
           ON CONFLICT (contest_id, team_id) WHERE team_id IS NOT NULL DO NOTHING`, [contest.id, user.team_id, team[0].name, tNow]);
      } else {
        await run(
          `INSERT INTO entries (contest_id, user_id, label, created_at) VALUES ($1, $2, $3, $4)
           ON CONFLICT (contest_id, user_id) WHERE user_id IS NOT NULL DO NOTHING`, [contest.id, user.id, user.name, tNow]);
      }
      const e = await findPlayEntry(contest, user, run);
      if (!e.entry) throw fail('Could not enter the contest. Please try again.');
      await run(
        `INSERT INTO entry_members (entry_id, user_id, name, joined_at, pledged_at) VALUES ($1, $2, $3, $4, $4)
         ON CONFLICT (entry_id, user_id) DO UPDATE SET pledged_at = COALESCE(entry_members.pledged_at, EXCLUDED.pledged_at)`,
        [e.entry.id, user.id, user.name, tNow]);
    });
    found = await findPlayEntry(contest, user);
  }
  return buildState(contest, user, found.entry);
}

/** Where am I in this contest? (Called on page load, at the start time, and after a teammate submits.) */
export async function contestState(p) {
  const user = await requireUser(p);
  const contest = await requireContest(p.contest);
  if (!contest.listed) throw fail('This contest is not open.', { gone: true });
  const entry = await requirePlayEntry(contest, user);
  return buildState(contest, user, entry);
}

/**
 * Keeps the typed-but-unsubmitted answers of the current round in sync between a participant's (or team's) devices.
 * One call stores this device's edits and returns the latest answers, so it doubles as the periodic check-in:
 * it also tells the caller if a teammate has submitted (currentRound > round), and carries the integrity log.
 */
export async function draftSync(p) {
  const user = await requireUser(p);
  const contest = await requireContest(p.contest);
  const entry = await requirePlayEntry(contest, user);
  const t = timeInfo(contest);
  const round = Number(p.round);
  const currentRound = entry.max_round + 1;
  const device = cleanDevice(p.device);
  const res = {
    ok: true,
    serverTime: t.serverTime,
    state: t.state,
    startTime: t.startTime,
    endTime: t.endTime,
    round,
    currentRound,
    finished: currentRound > contest.rounds,
    stale: false,
  };
  const open = acceptingAnswers(contest);
  if (contest.options.integrity.monitor && contest.startTime != null && t.serverTime >= contest.startTime
      && t.serverTime <= contest.endTime + 5 * 60000) {
    if (open && device && !res.finished) await recordPresence(contest, entry, user, device, str(p.info, 60));
    if (Array.isArray(p.events) && p.events.length) await recordEvents(contest, entry, user, device, p.events);
  }
  if (res.finished || round !== currentRound) { res.stale = true; return res; }
  if (!open) return res;
  const changes = parseDraftChanges(p.changes, contest.perRound);
  if (changes.length) await writeDraft(entry.id, round, changes, device, user.id);
  const d = await draftFor(entry.id, round, contest.perRound);
  res.answers = d.answers;
  res.stamps = d.stamps;
  res.devices = d.devices;
  return res;
}

function grade(contest, problems, round, given) {
  const slots = roundSlots(contest, problems, round);
  const answers = [];
  const auto = [];
  for (let i = 0; i < contest.perRound; i++) {
    const a = str(given[i], 2000).slice(0, MAX_ANSWER_LENGTH).trim();
    answers.push(a);
    auto.push(!!slots[i].answers && isCorrect(a, slots[i].answers));
  }
  return { answers, auto, manual: answers.map(() => null) };
}

/** Submit the current round. Locks it, grades it, and (guts) opens the next round. */
export async function submitRound(p) {
  const user = await requireUser(p);
  const contest = await requireContest(p.contest, true);
  const entry = await requirePlayEntry(contest, user);
  const t = timeInfo(contest);
  if (t.state === 'unscheduled' || t.state === 'before') throw fail('The contest has not started yet.');
  if (t.serverTime > contest.endTime + GRACE_MS) throw fail('Time is up — submissions are closed.', { closed: true });
  const round = Number(p.round);
  if (!Number.isInteger(round) || round < 1 || round > contest.rounds) throw fail('Invalid round.');
  const given = Array.isArray(p.answers) ? p.answers : [];
  const problems = await contestProblems(contest.id, true);
  const g = grade(contest, problems, round, given);
  await tx(async (run) => {
    await run('SELECT id FROM entries WHERE id = $1 FOR UPDATE', [entry.id]);     // one submission at a time per entry
    const done = await run('SELECT COALESCE(max(round), 0) AS m FROM submissions WHERE entry_id = $1', [entry.id]);
    const current = done[0].m + 1;
    if (current > contest.rounds) throw fail(contest.rounds > 1 ? 'Every round has already been submitted.' : 'Your answers have already been submitted.', { already: true });
    if (round !== current) throw fail('You are on round ' + current + ', not round ' + round + '. Reload the page.', { already: true });
    await run(
      `INSERT INTO submissions (entry_id, round, answers, auto, manual, submitted_at, submitted_by, final)
       VALUES ($1, $2, $3::jsonb, $4::jsonb, $5::jsonb, $6, $7, false)`,
      [entry.id, round, JSON.stringify(g.answers), JSON.stringify(g.auto), JSON.stringify(g.manual), now(), user.id]);
  });
  const fresh = await findPlayEntry(contest, user);
  return buildState(contest, user, fresh.entry);
}

/**
 * Once a contest is over (plus the grace period), grade what was typed but never submitted. Runs once per contest,
 * the first time anything asks about the contest afterwards. If the organizer later extends the contest, these
 * automatic submissions are taken back (see admin.js) and everyone continues where they were.
 */
export async function finalizeIfDue(contest) {
  if (contest.startTime == null || contest.finalizedAt != null) return false;
  if (now() <= contest.endTime + GRACE_MS) return false;
  const problems = await contestProblems(contest.id, true);
  const done = await tx(async (run) => {
    const rows = await run('SELECT start_time, duration_min, finalized_at, rounds, per_round FROM contests WHERE id = $1 FOR UPDATE', [contest.id]);
    if (!rows.length || rows[0].finalized_at != null || rows[0].start_time == null) return false;
    const end = Number(rows[0].start_time) + rows[0].duration_min * 60000;
    if (now() <= end + GRACE_MS) return false;        // it was extended a moment ago
    const entries = await run(
      `SELECT e.id, COALESCE((SELECT max(s.round) FROM submissions s WHERE s.entry_id = e.id), 0) AS max_round
         FROM entries e WHERE e.contest_id = $1`, [contest.id]);
    for (const e of entries) {
      const round = e.max_round + 1;
      if (round > contest.rounds) continue;
      const d = await draftFor(e.id, round, contest.perRound, run);
      if (!d.answers.some((a) => a.trim())) continue;
      const g = grade(contest, problems, round, d.answers);
      await run(
        `INSERT INTO submissions (entry_id, round, answers, auto, manual, submitted_at, submitted_by, final)
         VALUES ($1, $2, $3::jsonb, $4::jsonb, $5::jsonb, $6, NULL, true) ON CONFLICT (entry_id, round) DO NOTHING`,
        [e.id, round, JSON.stringify(g.answers), JSON.stringify(g.auto), JSON.stringify(g.manual), end]);
    }
    await run('UPDATE contests SET finalized_at = $1 WHERE id = $2', [now(), contest.id]);
    return true;
  });
  if (done) { clearContestCache(contest.id); contest.finalizedAt = now(); }
  return done;
}

// ---------- scores ----------
export const effective = (s) => s.auto.map((a, i) => (s.manual && s.manual[i] != null ? !!s.manual[i] : !!a));

/**
 * Every entry of a contest with its score, ranked. Scores are always recomputed from the stored right/wrong marks
 * (automatic grade, unless an organizer overrode it), so overrides and changed point values count immediately.
 */
export async function computeScores(contest, problems) {
  const ptsOf = new Map();
  problems.forEach((pr) => ptsOf.set(pr.round + ':' + pr.n, pr.points));
  const entries = await q(
    `SELECT e.id, e.team_id, e.user_id, e.label, e.created_at,
            t.name AS team_name, u.name AS user_name, u.username, ut.name AS user_team
       FROM entries e
       LEFT JOIN teams t ON t.id = e.team_id
       LEFT JOIN users u ON u.id = e.user_id
       LEFT JOIN teams ut ON ut.id = u.team_id
      WHERE e.contest_id = $1`, [contest.id]);
  const ids = entries.map((e) => e.id);
  const subs = ids.length ? await q('SELECT * FROM submissions WHERE entry_id = ANY($1::bigint[]) ORDER BY round', [ids]) : [];
  const members = ids.length ? await q(
    `SELECT m.entry_id, m.user_id, m.name, m.joined_at, m.pledged_at, u.name AS current_name, u.username, u.email
       FROM entry_members m LEFT JOIN users u ON u.id = m.user_id
      WHERE m.entry_id = ANY($1::bigint[]) ORDER BY m.joined_at, m.user_id`, [ids]) : [];
  const byId = new Map();
  entries.forEach((e) => byId.set(e.id, {
    id: e.id,
    kind: e.team_id ? 'team' : 'user',
    teamId: e.team_id,
    userId: e.user_id,
    name: (e.team_id ? e.team_name : e.user_name) || e.label,
    username: e.username || '',
    team: e.team_id ? '' : (e.user_team || ''),
    members: [],
    score: 0,
    correct: 0,
    rounds: {},
    last: 0,
    maxRound: 0,
    enteredAt: Number(e.created_at),
  }));
  members.forEach((m) => {
    const e = byId.get(m.entry_id);
    if (e) e.members.push({ id: m.user_id, name: m.current_name || m.name, username: m.username || '', email: m.email || '', pledgedAt: m.pledged_at == null ? null : Number(m.pledged_at) });
  });
  subs.forEach((s) => {
    const e = byId.get(s.entry_id);
    if (!e) return;
    const marks = effective(s);
    let points = 0;
    marks.forEach((ok, i) => {
      if (ok && i < contest.perRound) { points += ptsOf.get(s.round + ':' + (i + 1)) || 0; e.correct++; }
    });
    e.rounds[s.round] = {
      answers: s.answers, auto: s.auto, manual: s.manual, correct: marks, points,
      at: Number(s.submitted_at), by: s.submitted_by, final: s.final,
    };
    e.score += points;
    e.last = Math.max(e.last, Number(s.submitted_at));
    e.maxRound = Math.max(e.maxRound, s.round);
  });
  const list = [...byId.values()].sort((a, b) =>
    b.score - a.score || (a.last || Infinity) - (b.last || Infinity) || a.name.localeCompare(b.name) || a.id - b.id);
  let rank = 0;
  let prev = null;
  list.forEach((e, i) => {
    if (e.score !== prev) { rank = i + 1; prev = e.score; }   // equal scores share a rank
    e.rank = rank;
  });
  return list;
}

/** The ranking with total scores, if it may be seen right now (live guts leaderboard, or results after the contest). */
export async function leaderboard(p) {
  const contest = await requireContest(p.contest);
  if (!contest.listed) throw fail('That contest does not exist (it may have been removed).', { gone: true });
  await finalizeIfDue(contest);
  const phase = resultsPhase(contest);
  const base = Object.assign({ contest: publicContest(contest) }, timeInfo(contest));
  if (!phase.live && !phase.ranking) {
    let why = 'This contest has no leaderboard.';
    if (!phase.over) why = contest.format === 'guts' ? 'The organizers have switched off the live leaderboard for this contest.' : 'This round has no live leaderboard. Results may be shown after it ends.';
    else if (contest.options.results.mode === 'manual' && !contest.resultsPublished && contest.options.results.ranking) why = 'Results have not been published yet. Check back later.';
    else why = 'The organizers are not showing a ranking for this contest.';
    return Object.assign({ ok: false, hidden: true, error: why }, base);
  }
  const user = await optionalUser(p);
  let mine = null;
  if (user) mine = await findMemberEntry(contest, user);
  if (phase.audience === 'participants' && !mine) {
    return Object.assign({
      ok: false, hidden: true, needLogin: !user,
      error: user ? 'Only people who took part in this contest can see its leaderboard.' : 'Log in to see this leaderboard (it is only shown to people who took part).',
    }, base);
  }
  const problems = await contestProblems(contest.id);
  const scores = await computeScores(contest, problems);
  return Object.assign({
    ok: true,
    live: phase.live && !phase.final,
    final: phase.final,
    maxScore: maxScore(contest, problems),
    rows: scores.map((e) => ({
      rank: e.rank, name: e.name, score: e.score,
      rounds: Object.keys(e.rounds).length,
      you: !!mine && mine.id === e.id,
    })),
  }, base);
}

/** After the contest, if the organizer allows it: which of my (team's) answers were right, and optionally the key. */
export async function myResults(p) {
  const user = await requireUser(p);
  const contest = await requireContest(p.contest);
  if (!contest.listed) throw fail('That contest does not exist (it may have been removed).', { gone: true });
  await finalizeIfDue(contest);
  const phase = resultsPhase(contest);
  const base = Object.assign({ contest: publicContest(contest) }, timeInfo(contest));
  const entry = await findMemberEntry(contest, user);
  if (!entry) return Object.assign({ ok: false, hidden: true, error: 'You did not take part in this contest.' }, base);
  if (!phase.own) {
    return Object.assign({
      ok: false, hidden: true,
      error: !phase.over ? 'Results are not available while the contest is running.'
        : (contest.options.results.mode === 'manual' && !contest.resultsPublished && contest.options.results.own)
          ? 'Results have not been published yet. Check back later.'
          : 'The organizers are not showing individual results for this contest.',
    }, base);
  }
  const problems = await contestProblems(contest.id);
  const scores = await computeScores(contest, problems);
  const mine = scores.find((e) => e.id === entry.id);
  const until = now() + 12 * HOUR - (now() % HOUR);
  const rounds = [];
  for (let r = 1; r <= contest.rounds; r++) {
    const sub = mine && mine.rounds[r];
    if (!sub && !phase.key) continue;       // problems of rounds this entry never reached stay unseen unless the key is out
    const out = { round: r, submitted: !!sub, points: sub ? sub.points : 0, problems: [] };
    for (const slot of roundSlots(contest, problems, r)) {
      const i = slot.n - 1;
      const item = {
        n: slot.n, text: slot.body, points: slot.points, image: await imageLink(contest, slot, until),
        yours: sub ? (sub.answers[i] || '') : '', correct: sub ? !!sub.correct[i] : false,
      };
      if (phase.key) { item.accepted = slot.answers; item.solution = slot.solution; }
      out.problems.push(item);
    }
    rounds.push(out);
  }
  return Object.assign({
    ok: true,
    name: mine ? mine.name : entry.label,
    score: mine ? mine.score : 0,
    maxScore: maxScore(contest, problems),
    rank: phase.ranking && mine ? mine.rank : null,
    of: phase.ranking ? scores.length : null,
    key: phase.key,
    rounds,
  }, base);
}
