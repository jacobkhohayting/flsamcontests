// Everything the organizers do on the admin page. Every action here first checks the admin login.

import { randomBytes } from 'node:crypto';
import { q, tx, databaseSource } from './db.js';
import { ready } from './schema.js';
import { getSettings, saveSettings, sanitizeSettings } from './settings.js';
import {
  adminPassword, makeAdminToken, requireAdmin, sameSecret, hashPassword,
  assertNotLimited, recordFailure, clearFailures, hashedIp, makeTokenUntil,
} from './auth.js';
import {
  checkUsername, checkName, checkPassword, checkTeamName, newTeamCode, removeFromTeam, EMAIL_RE,
} from './accounts.js';
import {
  FORMATS, GRACE_MS, LIMITS, allContests, findContest, requireContest, contestProblems, roundSlots,
  timeInfo, publicContest, sanitizeContestInput, maxScore, clearContestCache, resultsPhase,
} from './contests.js';
import { computeScores, draftFor, finalizeIfDue } from './play.js';
import { integrityReport, purgeExpired } from './integrity.js';
import { buildTables, peopleTable, TABLES } from './exports.js';
import { isCorrect, normalizeAnswer } from './grading.js';
import { now, str, int, bool, slug, cleanName, nameKey, fail, randomCode } from './util.js';

const HOUR = 3600 * 1000;
const MAX_IMAGE_CHARS = 1400000;        // ~1 MB of image data per figure
const MAX_TEXT = 20000;

// ---------- login ----------
export async function adminLogin(p, ctx) {
  if (!adminPassword()) {
    throw fail('No admin password has been set yet. In Vercel, open the project → Settings → Environment Variables, add ADMIN_PASSWORD, then redeploy.', { setup: 'password' });
  }
  const ipKey = 'admin:' + (await hashedIp(ctx.ip));
  await assertNotLimited(ipKey, 8, 'Too many wrong admin passwords from this network.');
  await assertNotLimited('admin:all', 60, 'Too many wrong admin passwords.');
  if (!sameSecret(String(p.password == null ? '' : p.password).trim(), adminPassword())) {
    await recordFailure(ipKey, 15 * 60 * 1000);
    await recordFailure('admin:all', 15 * 60 * 1000);
    throw fail('That admin password is not right.');
  }
  await clearFailures(ipKey);
  return { ok: true, adminToken: await makeAdminToken(), serverTime: now() };
}

// ---------- overview ----------
function contestWarnings(contest, problems, settings) {
  const w = [];
  const t = timeInfo(contest);
  let empty = 0;
  let noKey = 0;
  for (let r = 1; r <= contest.rounds; r++) {
    roundSlots(contest, problems, r).forEach((s) => {
      if (!s.body.trim() && !s.image) empty++;
      else if (!s.answers.trim()) noKey++;
    });
  }
  if (empty) w.push(empty + (empty === 1 ? ' problem has' : ' problems have') + ' no text yet.');
  if (noKey) w.push(noKey + (noKey === 1 ? ' problem has' : ' problems have') + ' no accepted answer, so every answer to ' + (noKey === 1 ? 'it' : 'them') + ' would be marked wrong.');
  if (t.state === 'unscheduled') w.push('No start time yet.');
  if (!contest.listed) w.push('Hidden: participants cannot see or enter it until you switch on "Open to participants".');
  if (contest.options.integrity.monitor && !settings.organizerContact) w.push('Monitoring is on, but the privacy page has no organizer contact yet (Settings).');
  return w;
}

export async function adminOverview(p) {
  await requireAdmin(p);
  await ready();
  const settings = await getSettings(true);
  const contests = await allContests(true);
  const counts = await q(
    `SELECT e.contest_id, count(DISTINCT e.id)::int AS entries, count(s.entry_id)::int AS submissions
       FROM entries e LEFT JOIN submissions s ON s.entry_id = e.id GROUP BY e.contest_id`);
  const byId = new Map(counts.map((r) => [r.contest_id, r]));
  const people = await q('SELECT (SELECT count(*)::int FROM users) AS users, (SELECT count(*)::int FROM teams) AS teams');
  const list = [];
  for (const c of contests) {
    const problems = await contestProblems(c.id, true);
    const n = byId.get(c.id) || { entries: 0, submissions: 0 };
    list.push(Object.assign(publicContest(c), {
      listed: c.listed, passcode: c.passcode, resultsPublished: c.resultsPublished, options: c.options,
      entries: n.entries, submissions: n.submissions, warnings: contestWarnings(c, problems, settings),
    }));
  }
  let expiring = 0;
  if (settings.retainAccountDays > 0) {
    const soon = now() - (settings.retainAccountDays - 30) * 24 * HOUR;
    expiring = (await q('SELECT count(*)::int AS n FROM users WHERE COALESCE(last_seen, created_at) < $1', [soon]))[0].n;
  }
  const todo = [];
  if (!settings.organizerName || !settings.organizerContact) todo.push('Add your name and a contact address in Settings — the privacy page shows them to participants and parents.');
  if (settings.signup === 'closed' && people[0].users === 0) todo.push('Sign-up is closed and there are no accounts yet. Create accounts under People, or open sign-up in Settings.');
  if (!contests.length) todo.push('Create your first contest.');
  return {
    ok: true, serverTime: now(), settings, database: databaseSource(),
    contests: list, people: people[0], accountsExpiringSoon: expiring, todo,
    formats: Object.keys(FORMATS).map((k) => ({ id: k, label: FORMATS[k].label, team: FORMATS[k].team, multiRound: FORMATS[k].multiRound })),
    limits: LIMITS, tables: TABLES,
  };
}

// ---------- contests ----------
async function adminImageLink(contest, slot) {
  if (!slot.image) return '';
  if (slot.image !== 'data') return slot.image;
  const until = now() - (now() % HOUR) + 13 * HOUR;
  const token = await makeTokenUntil({ t: 'i', c: contest.id, r: slot.round, n: slot.n, v: slot.updatedAt }, until);
  return '/api/contest?img=' + encodeURIComponent(token);
}

function adminContest(c) {
  return Object.assign(publicContest(c), {
    listed: c.listed, passcode: c.passcode, options: c.options, rules: c.rules,
    resultsPublished: c.resultsPublished, finalizedAt: c.finalizedAt, phase: resultsPhase(c),
  });
}

export async function contestGet(p) {
  await requireAdmin(p);
  const contest = await requireContest(p.contest, true);
  const settings = await getSettings();
  const problems = await contestProblems(contest.id, true);
  const sources = await q("SELECT round, n, image_source FROM problems WHERE contest_id = $1 AND image_source <> ''", [contest.id]);
  const srcOf = new Map(sources.map((r) => [r.round + ':' + r.n, r.image_source]));
  const out = [];
  for (let r = 1; r <= contest.rounds; r++) {
    for (const s of roundSlots(contest, problems, r)) {
      out.push({
        round: s.round, n: s.n, body: s.body, answers: s.answers, points: s.points, solution: s.solution,
        image: await adminImageLink(contest, s), imageKind: !s.image ? '' : s.image === 'data' ? 'stored' : 'link',
        imageSource: srcOf.get(s.round + ':' + s.n) || '', filled: !!(s.body.trim() || s.image),
      });
    }
  }
  const entries = (await q('SELECT count(*)::int AS n FROM entries WHERE contest_id = $1', [contest.id]))[0].n;
  return {
    ok: true, serverTime: now(), contest: adminContest(contest), problems: out, entries,
    maxScore: maxScore(contest, problems), warnings: contestWarnings(contest, problems, settings),
  };
}

async function uniqueContestId(wanted) {
  const base = slug(wanted) || 'contest';
  const taken = new Set((await q('SELECT id FROM contests')).map((r) => r.id));
  if (!taken.has(base)) return base;
  for (let i = 2; i < 1000; i++) {
    const id = (base.slice(0, 36) + '-' + i);
    if (!taken.has(id)) return id;
  }
  throw fail('Could not find a free contest ID. Type one yourself.');
}

export async function contestSave(p) {
  await requireAdmin(p);
  await ready();
  const data = p.data && typeof p.data === 'object' ? Object.assign({}, p.data) : {};
  const existing = p.contest ? await findContest(p.contest, true) : null;
  if (p.contest && !existing) throw fail('That contest no longer exists.', { gone: true });
  if (data.startIn !== undefined && data.startIn !== null && data.startIn !== '') {
    data.startTime = now() + int(data.startIn, 60, 0, 7 * 24 * 3600) * 1000;        // "start in N seconds"
  }
  if (existing && data.endNow === true) {
    const t = timeInfo(existing);
    if (t.state !== 'running') throw fail('This contest is not running.');
    data.durationMinutes = Math.max(1, Math.ceil((now() - existing.startTime) / 60000));
  }
  const c = sanitizeContestInput(data, existing);
  const t = now();
  if (!existing) {
    let id;
    if (data.id) {
      id = slug(data.id);
      if (!id) throw fail('The contest ID can only contain letters, numbers and dashes.');
      if (await findContest(id, true)) throw fail('There is already a contest with the ID "' + id + '".');
    } else {
      id = await uniqueContestId(c.title);
    }
    await q(
      `INSERT INTO contests (id, title, format, listed, passcode, start_time, duration_min, rounds, per_round, options, rules, created_at, updated_at)
       VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9, $10::jsonb, $11, $12, $12)`,
      [id, c.title, c.format, c.listed, c.passcode, c.startTime, c.durationMinutes, c.rounds, c.perRound, JSON.stringify(c.options), c.rules, t]);
    clearContestCache(id);
    return { ok: true, id };
  }

  // Fewer rounds or questions than before: problems outside the new size would be thrown away. Ask first.
  if (c.rounds < existing.rounds || c.perRound < existing.perRound) {
    const lost = (await q(
      `SELECT count(*)::int AS n FROM problems WHERE contest_id = $1 AND (round > $2 OR n > $3) AND (body <> '' OR answers <> '' OR image <> '')`,
      [existing.id, c.rounds, c.perRound]))[0].n;
    if (lost && p.confirmShrink !== true) {
      throw fail(lost + (lost === 1 ? ' problem that you already wrote does' : ' problems that you already wrote do') + ' not fit in the new size and would be deleted.', { needConfirm: 'shrink', count: lost });
    }
  }
  let reopened = 0;
  await tx(async (run) => {
    await run(
      `UPDATE contests SET title = $2, listed = $3, passcode = $4, start_time = $5, duration_min = $6, rounds = $7, per_round = $8,
              options = $9::jsonb, rules = $10, updated_at = $11 WHERE id = $1`,
      [existing.id, c.title, c.listed, c.passcode, c.startTime, c.durationMinutes, c.rounds, c.perRound, JSON.stringify(c.options), c.rules, t]);
    await run('DELETE FROM problems WHERE contest_id = $1 AND (round > $2 OR n > $3)', [existing.id, c.rounds, c.perRound]);
    // The contest was over and its unsubmitted answers were graded automatically, but now it runs again (new start
    // time or more minutes): take those automatic submissions back so everyone continues where they were.
    const newEnd = c.startTime == null ? null : c.startTime + c.durationMinutes * 60000;
    if (existing.finalizedAt != null && (newEnd == null || newEnd + GRACE_MS > t)) {
      const del = await run(
        'DELETE FROM submissions WHERE final = true AND entry_id IN (SELECT id FROM entries WHERE contest_id = $1) RETURNING entry_id', [existing.id]);
      reopened = del.length;
      await run('UPDATE contests SET finalized_at = NULL WHERE id = $1', [existing.id]);
    }
  });
  clearContestCache(existing.id);
  return { ok: true, id: existing.id, reopened };
}

export async function contestDelete(p) {
  await requireAdmin(p);
  const contest = await requireContest(p.contest, true);
  if (str(p.confirm, 100).toLowerCase() !== contest.id) throw fail('Type the contest ID to confirm deleting it.', { needConfirm: 'delete' });
  await q('DELETE FROM contests WHERE id = $1', [contest.id]);
  clearContestCache(contest.id);
  return { ok: true };
}

/** A copy with the same settings and problems, no participants, hidden and unscheduled. */
export async function contestDuplicate(p) {
  await requireAdmin(p);
  const src = await requireContest(p.contest, true);
  const title = str(p.title, 100) || (src.title + ' (copy)');
  const id = await uniqueContestId(p.id || title);
  const t = now();
  await tx(async (run) => {
    await run(
      `INSERT INTO contests (id, title, format, listed, passcode, start_time, duration_min, rounds, per_round, options, rules, created_at, updated_at)
       VALUES ($1, $2, $3, false, $4, NULL, $5, $6, $7, $8::jsonb, $9, $10, $10)`,
      [id, title, src.format, src.passcode, src.durationMinutes, src.rounds, src.perRound, JSON.stringify(src.options), src.rules, t]);
    await run(
      `INSERT INTO problems (contest_id, round, n, body, answers, points, solution, image, image_source, updated_at)
       SELECT $1, round, n, body, answers, points, solution, image, image_source, $3 FROM problems WHERE contest_id = $2`, [id, src.id, t]);
  });
  clearContestCache(id);
  return { ok: true, id };
}

// ---------- problems ----------
/** Accepts an https link, a data: image, or pasted SVG markup. Returns what is stored ('' = no figure). */
export function cleanImage(v) {
  let s = v == null ? '' : String(v).trim();
  if (!s) return '';
  if (/^<\?xml|^<svg[\s>]|^<!DOCTYPE svg/i.test(s)) {
    if (!/<svg[\s>]/i.test(s)) throw fail('That does not look like a complete SVG image.');
    s = 'data:image/svg+xml;base64,' + Buffer.from(s, 'utf8').toString('base64');
  }
  if (/^data:/i.test(s)) {
    if (!/^data:image\/(png|jpeg|gif|webp|svg\+xml)(;charset=[^;,]+)?(;base64)?,/i.test(s)) {
      throw fail('Figures must be PNG, JPEG, GIF, WebP or SVG images.');
    }
    if (s.length > MAX_IMAGE_CHARS) throw fail('That figure is too large (about 1 MB max). Export it smaller, or as SVG.');
    return s;
  }
  if (/^https:\/\/[^\s"'<>]+$/i.test(s) && s.length <= 1000) return s;
  throw fail('A figure must be an uploaded image, pasted SVG, or a link that starts with https://');
}

function cleanProblem(i, contest) {
  const round = int(i.round, 0);
  const n = int(i.n, 0);
  if (round < 1 || round > contest.rounds || n < 1 || n > contest.perRound) {
    throw fail('Problem ' + (contest.rounds > 1 ? 'round ' + i.round + ' #' + i.n : '#' + i.n) + ' is outside this contest (it has ' +
      (contest.rounds > 1 ? contest.rounds + ' rounds of ' : '') + contest.perRound + ' problems). Change the contest size first.');
  }
  const out = { round, n };
  if (i.body !== undefined) out.body = str(i.body, MAX_TEXT);
  if (i.answers !== undefined) out.answers = str(i.answers, 1000);
  if (i.points !== undefined) out.points = int(i.points, 1, 0, 1000);
  if (i.solution !== undefined) out.solution = str(i.solution, MAX_TEXT);
  if (i.image !== undefined) out.image = cleanImage(i.image);
  if (i.imageSource !== undefined) out.image_source = str(i.imageSource, MAX_TEXT);
  return out;
}

async function upsertProblem(run, contestId, pr, t) {
  const cols = ['body', 'answers', 'points', 'solution', 'image', 'image_source'].filter((k) => pr[k] !== undefined);
  const names = ['contest_id', 'round', 'n', 'updated_at'].concat(cols);
  const vals = [contestId, pr.round, pr.n, t].concat(cols.map((k) => pr[k]));
  const ph = vals.map((_, i) => '$' + (i + 1));
  const sets = ['updated_at = EXCLUDED.updated_at'].concat(cols.map((k) => k + ' = EXCLUDED.' + k));
  await run(
    'INSERT INTO problems (' + names.join(', ') + ') VALUES (' + ph.join(', ') + ') ON CONFLICT (contest_id, round, n) DO UPDATE SET ' + sets.join(', '),
    vals);
}

/** Save one problem (only the fields that are sent change). */
export async function problemSave(p) {
  await requireAdmin(p);
  const contest = await requireContest(p.contest, true);
  const pr = cleanProblem(p.problem || {}, contest);
  await upsertProblem(q, contest.id, pr, now());
  clearContestCache(contest.id);
  return { ok: true };
}

/** Save many problems at once (import from LaTeX or a spreadsheet). With replace = true, all other problems are removed. */
export async function problemsImport(p) {
  await requireAdmin(p);
  const contest = await requireContest(p.contest, true);
  const list = Array.isArray(p.problems) ? p.problems.slice(0, 2500) : [];
  const cleaned = list.map((i) => cleanProblem(i, contest));
  const t = now();
  await tx(async (run) => {
    if (p.replace === true) await run('DELETE FROM problems WHERE contest_id = $1', [contest.id]);
    for (const pr of cleaned) await upsertProblem(run, contest.id, pr, t);
  });
  clearContestCache(contest.id);
  return { ok: true, saved: cleaned.length };
}

/** Would this answer be marked right? (The "test an answer" box in the problem editor.) */
export async function gradeCheck(p) {
  await requireAdmin(p);
  const given = str(p.given, 400);
  const accepted = str(p.accepted, 1000);
  return { ok: true, correct: isCorrect(given, accepted), normalized: normalizeAnswer(given), acceptedNormalized: accepted.split('|').map(normalizeAnswer).filter(Boolean) };
}

/**
 * Turns Asymptote code into an SVG figure by sending it to the public Asymptote server run by the Asymptote
 * project (University of Alberta). Browsers and Vercel cannot run Asymptote themselves. Only organizers can call
 * this, and only the drawing code is sent.
 */
export async function asyCompile(p) {
  await requireAdmin(p);
  let code = String(p.code == null ? '' : p.code).replace(/^\s*\[asy\]/i, '').replace(/\[\/asy\]\s*$/i, '')
    .replace(/^\s*\\begin\{asy\}/, '').replace(/\\end\{asy\}\s*$/, '').trim();
  if (!code) throw fail('Paste some Asymptote code first.');
  if (code.length > 60000) throw fail('That is too much Asymptote code for one figure.');
  if (p.preamble) code = String(p.preamble).slice(0, 2000) + '\n' + code;
  const base = (process.env.ASYMPTOTE_URL || 'http://asymptote.ualberta.ca:10007').replace(/\/+$/, '');
  const ctrl = new AbortController();
  const timer = setTimeout(() => ctrl.abort(), 25000);
  let text;
  let status = 0;
  try {
    const res = await fetch(base + '/?f=svg', { method: 'POST', body: code, headers: { 'Content-Type': 'text/plain' }, signal: ctrl.signal });
    status = res.status;
    text = await res.text();
  } catch (err) {
    throw fail('Could not reach the Asymptote server (' + base.replace(/^https?:\/\//, '') + '). It may be down or slow right now. ' +
      'You can still compile the figure on your computer (asy -f svg file.asy) and upload the SVG.', { asyDown: true });
  } finally {
    clearTimeout(timer);
  }
  const start = text.search(/<svg[\s>]/i);
  if (status >= 400 || start < 0 || !/<\/svg>\s*$/i.test(text)) {
    const msg = text.replace(/<[^>]*>/g, ' ').replace(/\s+/g, ' ').trim().slice(0, 600);
    throw fail('Asymptote could not draw this figure' + (msg ? ': ' + msg : '.'), { asyError: true });
  }
  if (text.length > MAX_IMAGE_CHARS * 0.7) throw fail('The figure Asymptote produced is too large to store. Simplify it, or upload a PNG instead.');
  return { ok: true, svg: text, image: 'data:image/svg+xml;base64,' + Buffer.from(text, 'utf8').toString('base64') };
}

// ---------- participants, grades ----------
export async function contestScores(p) {
  await requireAdmin(p);
  const contest = await requireContest(p.contest, true);
  await finalizeIfDue(contest);
  const fresh = await requireContest(p.contest, true);
  const problems = await contestProblems(fresh.id, true);
  const scores = await computeScores(fresh, problems);
  const key = [];
  for (let r = 1; r <= fresh.rounds; r++) roundSlots(fresh, problems, r).forEach((s) => key.push({ round: s.round, n: s.n, answers: s.answers, points: s.points }));
  return { ok: true, serverTime: now(), contest: adminContest(fresh), scores, key, maxScore: maxScore(fresh, problems) };
}

/** One entry in detail: who typed which answer and when (also for rounds not submitted yet). */
export async function entryDetail(p) {
  await requireAdmin(p);
  const contest = await requireContest(p.contest, true);
  const entryId = int(p.entry, 0);
  const rows = await q('SELECT id FROM entries WHERE id = $1 AND contest_id = $2', [entryId, contest.id]);
  if (!rows.length) throw fail('That participant is no longer in this contest.', { gone: true });
  const drafts = await q(
    `SELECT d.round, d.n, d.value, d.stamp, d.device, u.name AS typed_by
       FROM drafts d LEFT JOIN users u ON u.id = d.user_id WHERE d.entry_id = $1 ORDER BY d.round, d.n`, [entryId]);
  return {
    ok: true,
    drafts: drafts.map((d) => ({ round: d.round, n: d.n + 1, value: d.value, at: Number(d.stamp), device: d.device, by: d.typed_by || '' })),
  };
}

/** Mark one answer right or wrong by hand (value: true / false), or go back to the automatic grade (null). */
export async function submissionOverride(p) {
  await requireAdmin(p);
  const contest = await requireContest(p.contest, true);
  const entryId = int(p.entry, 0);
  const round = int(p.round, 0);
  const index = int(p.index, -1);
  if (index < 0 || index >= contest.perRound) throw fail('Invalid problem.');
  const value = p.value === true ? true : p.value === false ? false : null;
  await tx(async (run) => {
    const rows = await run(
      `SELECT s.manual FROM submissions s JOIN entries e ON e.id = s.entry_id
        WHERE s.entry_id = $1 AND s.round = $2 AND e.contest_id = $3 FOR UPDATE OF s`, [entryId, round, contest.id]);
    if (!rows.length) throw fail('That submission no longer exists.', { gone: true });
    const manual = Array.isArray(rows[0].manual) ? rows[0].manual.slice() : [];
    while (manual.length < contest.perRound) manual.push(null);
    manual[index] = value;
    await run('UPDATE submissions SET manual = $3::jsonb WHERE entry_id = $1 AND round = $2', [entryId, round, JSON.stringify(manual)]);
  });
  return { ok: true };
}

/** Re-run the automatic grading of every submission (after changing accepted answers). Hand-made marks are kept. */
export async function regrade(p) {
  await requireAdmin(p);
  const contest = await requireContest(p.contest, true);
  const problems = await contestProblems(contest.id, true);
  let changed = 0;
  await tx(async (run) => {
    const subs = await run(
      'SELECT s.entry_id, s.round, s.answers, s.auto FROM submissions s JOIN entries e ON e.id = s.entry_id WHERE e.contest_id = $1 FOR UPDATE OF s', [contest.id]);
    for (const s of subs) {
      const slots = roundSlots(contest, problems, s.round);
      const auto = [];
      for (let i = 0; i < contest.perRound; i++) auto.push(!!slots[i].answers && isCorrect((s.answers || [])[i] || '', slots[i].answers));
      if (JSON.stringify(auto) !== JSON.stringify(s.auto)) {
        changed++;
        await run('UPDATE submissions SET auto = $3::jsonb WHERE entry_id = $1 AND round = $2', [s.entry_id, s.round, JSON.stringify(auto)]);
      }
    }
  });
  return { ok: true, changed };
}

/** Undo a submission: that round (and any later ones) opens again for the participant. Their typed answers are still there. */
export async function submissionDelete(p) {
  await requireAdmin(p);
  const contest = await requireContest(p.contest, true);
  const entryId = int(p.entry, 0);
  const round = int(p.round, 0);
  const rows = await q(
    `DELETE FROM submissions s USING entries e WHERE e.id = s.entry_id AND e.contest_id = $1 AND s.entry_id = $2 AND s.round >= $3 RETURNING s.round`,
    [contest.id, entryId, round]);
  return { ok: true, removed: rows.length };
}

/** Remove a participant (team or person) from a contest together with their answers and integrity log. */
export async function entryDelete(p) {
  await requireAdmin(p);
  const contest = await requireContest(p.contest, true);
  const rows = await q('DELETE FROM entries WHERE id = $1 AND contest_id = $2 RETURNING id', [int(p.entry, 0), contest.id]);
  return { ok: true, removed: rows.length };
}

/** Remove every participant's answers from a contest (for example after a rehearsal). */
export async function contestReset(p) {
  await requireAdmin(p);
  const contest = await requireContest(p.contest, true);
  if (str(p.confirm, 100).toLowerCase() !== contest.id) throw fail('Type the contest ID to confirm.', { needConfirm: 'reset' });
  await tx(async (run) => {
    await run('DELETE FROM entries WHERE contest_id = $1', [contest.id]);
    await run('UPDATE contests SET finalized_at = NULL, results_published = false WHERE id = $1', [contest.id]);
  });
  clearContestCache(contest.id);
  return { ok: true };
}

export async function publishResults(p) {
  await requireAdmin(p);
  const contest = await requireContest(p.contest, true);
  await q('UPDATE contests SET results_published = $2, updated_at = $3 WHERE id = $1', [contest.id, bool(p.published), now()]);
  clearContestCache(contest.id);
  return { ok: true };
}

export async function integrity(p) {
  await requireAdmin(p);
  const contest = await requireContest(p.contest, true);
  const problems = await contestProblems(contest.id, true);
  const scores = await computeScores(contest, problems);
  const report = await integrityReport(contest, scores, true);
  return Object.assign({ ok: true, serverTime: now(), contest: adminContest(contest) }, report);
}

// ---------- people ----------
export async function peopleList(p) {
  await requireAdmin(p);
  await ready();
  const users = await q(
    `SELECT u.id, u.username, u.name, u.email, u.team_id, u.created_at, u.created_by, u.last_seen, t.name AS team
       FROM users u LEFT JOIN teams t ON t.id = u.team_id ORDER BY u.name, u.id LIMIT 5000`);
  const teams = await q(
    `SELECT t.id, t.name, t.code, t.captain_id, t.created_at,
            (SELECT count(*)::int FROM users u WHERE u.team_id = t.id) AS size,
            (SELECT count(*)::int FROM entries e WHERE e.team_id = t.id) AS entries
       FROM teams t ORDER BY t.name, t.id LIMIT 5000`);
  return {
    ok: true, serverTime: now(),
    users: users.map((u) => ({
      id: u.id, username: u.username, name: u.name, email: u.email, teamId: u.team_id, team: u.team || '',
      createdAt: Number(u.created_at), createdBy: u.created_by, lastSeen: u.last_seen == null ? null : Number(u.last_seen),
    })),
    teams: teams.map((t) => ({ id: t.id, name: t.name, code: t.code, captainId: t.captain_id, size: t.size, entries: t.entries, createdAt: Number(t.created_at) })),
  };
}

async function findOrCreateTeam(run, name) {
  const clean = checkTeamName(name);
  const rows = await run('SELECT id FROM teams WHERE name_key = $1', [nameKey(clean)]);
  if (rows.length) return rows[0].id;
  const code = await newTeamCode(run);
  const ins = await run('INSERT INTO teams (name, name_key, code, created_at) VALUES ($1, $2, $3, $4) RETURNING id', [clean, nameKey(clean), code, now()]);
  return ins[0].id;
}

async function freeUsername(run, name, taken) {
  let base = cleanName(name, 60).toLowerCase().normalize('NFKD').replace(/[̀-ͯ]/g, '').replace(/[^a-z0-9]+/g, '.').replace(/^\.+|\.+$/g, '').slice(0, 18);
  if (base.length < 3) base = (base + 'user').slice(0, 18);
  for (let i = 0; i < 500; i++) {
    const candidate = i === 0 ? base : base + (i + 1);
    if (taken.has(candidate)) continue;
    const rows = await run('SELECT 1 FROM users WHERE username_key = $1', [candidate]);
    if (!rows.length) { taken.add(candidate); return candidate; }
  }
  throw fail('Could not make a username for "' + name + '". Type one yourself.');
}

/**
 * Create accounts (one or many). Each row: { name, username?, password?, email?, team? }. Missing usernames and
 * passwords are generated. The passwords are returned once so the organizer can hand them out; afterwards only
 * their hashes exist.
 */
export async function usersCreate(p) {
  await requireAdmin(p);
  await ready();
  const rows = Array.isArray(p.users) ? p.users.slice(0, 500) : [];
  if (!rows.length) throw fail('Add at least one person.');
  const prepared = [];
  rows.forEach((r, i) => {
    const where = rows.length > 1 ? 'Row ' + (i + 1) + ': ' : '';
    try {
      const name = checkName(r.name);
      const username = str(r.username) ? checkUsername(r.username) : '';
      const password = str(r.password) ? checkPassword(String(r.password).trim(), 4) : randomCode(8, randomBytes).toLowerCase();
      const email = str(r.email, 120);
      if (email && !EMAIL_RE.test(email)) throw fail('that email address does not look right.');
      prepared.push({ name, username, password, email, team: str(r.team, 60) });
    } catch (err) {
      throw fail(where + err.message);
    }
  });
  const hashes = [];
  for (const r of prepared) hashes.push(await hashPassword(r.password));
  const created = [];
  await tx(async (run) => {
    const taken = new Set();
    for (let i = 0; i < prepared.length; i++) {
      const r = prepared[i];
      const username = r.username || await freeUsername(run, r.name, taken);
      const teamId = r.team ? await findOrCreateTeam(run, r.team) : null;
      const ins = await run(
        `INSERT INTO users (username, username_key, name, email, pass_hash, team_id, created_at, created_by)
         VALUES ($1, $2, $3, $4, $5, $6, $7, 'admin') ON CONFLICT (username_key) DO NOTHING RETURNING id`,
        [username, username.toLowerCase(), r.name, r.email, hashes[i], teamId, now()]);
      if (!ins.length) throw fail((prepared.length > 1 ? 'Row ' + (i + 1) + ': ' : '') + 'the username "' + username + '" is already taken.');
      if (teamId) await run('UPDATE teams SET captain_id = $1 WHERE id = $2 AND captain_id IS NULL', [ins[0].id, teamId]);
      created.push({ id: ins[0].id, name: r.name, username, password: r.password, team: r.team, email: r.email });
    }
  });
  return { ok: true, created };
}

export async function userUpdate(p) {
  await requireAdmin(p);
  const id = int(p.id, 0);
  const sets = [];
  const vals = [];
  const add = (sql, v) => { vals.push(v); sets.push(sql.replace('?', '$' + vals.length)); };
  if (p.name !== undefined) add('name = ?', checkName(p.name));
  if (p.email !== undefined) {
    const email = str(p.email, 120);
    if (email && !EMAIL_RE.test(email)) throw fail('That email address does not look right.');
    add('email = ?', email);
  }
  if (p.username !== undefined) {
    const username = checkUsername(p.username);
    add('username = ?', username);
    add('username_key = ?', username.toLowerCase());
  }
  let password = null;
  if (p.password !== undefined && p.password !== '') {
    password = p.password === true ? randomCode(8, randomBytes).toLowerCase() : checkPassword(String(p.password).trim(), 4);
    add('pass_hash = ?', await hashPassword(password));
    sets.push('token_version = token_version + 1');       // signs the person out everywhere
  }
  await tx(async (run) => {
    const rows = await run('SELECT id, team_id FROM users WHERE id = $1 FOR UPDATE', [id]);
    if (!rows.length) throw fail('That account no longer exists.', { gone: true });
    if (sets.length) {
      try {
        await run('UPDATE users SET ' + sets.join(', ') + ' WHERE id = $' + (vals.length + 1), vals.concat([id]));
      } catch (err) {
        if (err && err.code === '23505') throw fail('That username is already taken.');
        throw err;
      }
    }
    if (p.teamId !== undefined || p.team !== undefined) {
      let teamId = null;
      if (p.team !== undefined && str(p.team)) teamId = await findOrCreateTeam(run, p.team);
      else if (p.teamId) {
        const t = await run('SELECT id FROM teams WHERE id = $1', [int(p.teamId, 0)]);
        if (!t.length) throw fail('That team no longer exists.');
        teamId = t[0].id;
      }
      if (teamId !== rows[0].team_id) {
        await removeFromTeam(id, run);
        if (teamId) {
          await run('UPDATE users SET team_id = $1 WHERE id = $2', [teamId, id]);
          await run('UPDATE teams SET captain_id = $1 WHERE id = $2 AND captain_id IS NULL', [id, teamId]);
        }
      }
    }
  });
  return password ? { ok: true, password } : { ok: true };
}

export async function userDelete(p) {
  await requireAdmin(p);
  const id = int(p.id, 0);
  await tx(async (run) => {
    await removeFromTeam(id, run);
    await run('DELETE FROM users WHERE id = $1', [id]);
  });
  return { ok: true };
}

export async function teamCreate(p) {
  await requireAdmin(p);
  await ready();
  const name = checkTeamName(p.name);
  const exists = await q('SELECT 1 FROM teams WHERE name_key = $1', [nameKey(name)]);
  if (exists.length) throw fail('There is already a team called "' + name + '".');
  await tx(async (run) => { await findOrCreateTeam(run, name); });
  return { ok: true };
}

export async function teamUpdate(p) {
  await requireAdmin(p);
  const id = int(p.id, 0);
  await tx(async (run) => {
    const rows = await run('SELECT id FROM teams WHERE id = $1 FOR UPDATE', [id]);
    if (!rows.length) throw fail('That team no longer exists.', { gone: true });
    if (p.name !== undefined) {
      const name = checkTeamName(p.name);
      const clash = await run('SELECT 1 FROM teams WHERE name_key = $1 AND id <> $2', [nameKey(name), id]);
      if (clash.length) throw fail('There is already a team called "' + name + '".');
      await run('UPDATE teams SET name = $1, name_key = $2 WHERE id = $3', [name, nameKey(name), id]);
    }
    if (p.captainId !== undefined) {
      const m = await run('SELECT id FROM users WHERE id = $1 AND team_id = $2', [int(p.captainId, 0), id]);
      if (!m.length) throw fail('The captain must be a member of the team.');
      await run('UPDATE teams SET captain_id = $1 WHERE id = $2', [m[0].id, id]);
    }
    if (p.newCode === true) await run('UPDATE teams SET code = $1 WHERE id = $2', [await newTeamCode(run), id]);
  });
  return { ok: true };
}

/** Deletes a team. Its members keep their accounts; the team's contest results are deleted with it. */
export async function teamDelete(p) {
  await requireAdmin(p);
  const id = int(p.id, 0);
  const entries = (await q('SELECT count(*)::int AS n FROM entries WHERE team_id = $1', [id]))[0].n;
  if (entries && p.confirm !== true) {
    throw fail('This team has results in ' + entries + (entries === 1 ? ' contest' : ' contests') + '. Deleting the team deletes those results too.', { needConfirm: 'team', count: entries });
  }
  await q('DELETE FROM teams WHERE id = $1', [id]);
  return { ok: true };
}

// ---------- settings, exports, deleting data ----------
export async function settingsSave(p) {
  await requireAdmin(p);
  const current = await getSettings(true);
  const next = sanitizeSettings(p.settings || {}, current);
  if (p.exportKey === 'new') next.exportKey = randomBytes(18).toString('base64url');
  else if (p.exportKey === 'off') next.exportKey = '';
  if (p.settings && p.settings.signup === 'code' && !next.signupCode) {
    throw fail('Type a registration code, or choose another sign-up option.');
  }
  await saveSettings(next);
  return { ok: true, settings: next };
}

export async function exportTables(p) {
  await requireAdmin(p);
  const tz = str(p.tz, 60);
  if (p.people === true) return { ok: true, tables: { people: await peopleTable(tz) }, meta: {} };
  const contest = await requireContest(p.contest, true);
  await finalizeIfDue(contest);
  const fresh = await requireContest(p.contest, true);
  const out = await buildTables(fresh, { tz, tables: Array.isArray(p.tables) ? p.tables.filter((t) => TABLES.includes(t)) : undefined });
  return Object.assign({ ok: true }, out);
}

/** Run the automatic deletion now, and report what it removed. */
export async function purgeNow(p) {
  await requireAdmin(p);
  const removed = await purgeExpired(await getSettings(true));
  return { ok: true, removed };
}

/** Delete every account and team and everything they did. Contests, problems and settings stay. */
export async function deleteAllPeople(p) {
  await requireAdmin(p);
  if (str(p.confirm, 40) !== 'DELETE EVERYONE') throw fail('Type DELETE EVERYONE to confirm.', { needConfirm: 'everyone' });
  await tx(async (run) => {
    await run('DELETE FROM entries');
    await run('DELETE FROM users');
    await run('DELETE FROM teams');
    await run('UPDATE contests SET finalized_at = NULL, results_published = false');
  });
  clearContestCache();
  return { ok: true };
}
