// Integrity monitoring: storing what the contest page reports (leaving the page, copying, fullscreen, ...) and
// turning it into a report for the organizers.
//
// Deliberately NOT collected: screen contents, camera, microphone, keystrokes, clipboard contents, browsing
// history, other tabs, precise location, raw network addresses. Every signal here is something the page can see
// about itself, and all of it is listed for participants (and parents) on the privacy page before they take part.
//
// Signals are hints for a human to look at, never proof: a Zoom call, a notification or a flaky connection
// produces the same events as looking something up.

import { q } from './db.js';
import { now, str, int } from './util.js';
import { normalizeAnswer, sameAnswer } from './grading.js';
import { FORMATS } from './contests.js';

export const GAP_MS = 90000;             // no check-in for this long while the round is open counts as a gap
const MAX_EVENTS_PER_REQUEST = 40;
const MAX_EVENTS_PER_ENTRY = 6000;

export const EVENT_KINDS = {
  start: 'Opened the round on this device',
  away: 'Left the contest page',
  fs_exit: 'Left fullscreen',
  fs_declined: 'Did not enter fullscreen',
  copy: 'Tried to copy problem text',
  cut: 'Tried to cut text',
  paste: 'Pasted into an answer box',
  menu: 'Opened the right-click menu on a problem',
  key: 'Pressed a blocked shortcut',
  print: 'Tried to print the page',
  small: 'Made the window much smaller than the screen',
  screens: 'More than one display is connected',
  reload: 'Reloaded or reopened the page',
  stall: 'The page was frozen or the device was asleep',
  gap: 'No check-in from this device',
};

const DETAIL_KEYS = {
  hidden: 'bool', blocked: 'bool', fs: 'bool', screens: 'bool', touch: 'bool',
  len: 'int', w: 'int', h: 'int', sw: 'int', sh: 'int', gap: 'int',
  combo: 'str', ua: 'str', where: 'str',
};

function cleanDetail(x) {
  const out = {};
  if (!x || typeof x !== 'object') return out;
  for (const [k, kind] of Object.entries(DETAIL_KEYS)) {
    if (x[k] === undefined || x[k] === null) continue;
    if (kind === 'bool') out[k] = x[k] === true;
    else if (kind === 'int') out[k] = int(x[k], 0, 0, 100000000);
    else out[k] = str(x[k], 40).replace(/[^\w +.\-/()]/g, '');
  }
  return out;
}

/** Notes that this device checked in; if it had been silent for a long time during the round, logs the gap. */
export async function recordPresence(contest, entry, user, device, info) {
  const t = now();
  const rows = await q(
    `WITH prev AS (SELECT last_seen FROM presence WHERE entry_id = $1 AND user_id = $2 AND device = $3),
          up AS (
            INSERT INTO presence (entry_id, user_id, device, info, first_seen, last_seen) VALUES ($1, $2, $3, $4, $5, $5)
            ON CONFLICT (entry_id, user_id, device) DO UPDATE
              SET last_seen = GREATEST(presence.last_seen, EXCLUDED.last_seen),
                  info = CASE WHEN EXCLUDED.info <> '' THEN EXCLUDED.info ELSE presence.info END
            RETURNING 1)
     SELECT (SELECT last_seen FROM prev) AS prev, (SELECT count(*) FROM up) AS n`,
    [entry.id, user.id, device, info || '', t]);
  const prev = rows.length && rows[0].prev != null ? Number(rows[0].prev) : null;
  if (prev == null) return;
  const from = Math.max(prev, contest.startTime);
  const to = Math.min(t, contest.endTime);
  if (to - from > GAP_MS) {
    await q(
      `INSERT INTO events (contest_id, entry_id, user_id, device, kind, at, dur, detail, client_id)
       VALUES ($1, $2, $3, $4, 'gap', $5, $6, '{}'::jsonb, $7) ON CONFLICT (client_id) DO NOTHING`,
      [contest.id, entry.id, user.id, device, from, to - from, 'gap:' + entry.id + ':' + user.id + ':' + device + ':' + prev]);
  }
}

/** Stores a batch of events sent by the contest page. Re-sent events (after a network hiccup) are stored once. */
export async function recordEvents(contest, entry, user, device, events) {
  const t = now();
  const kinds = [];
  const ats = [];
  const durs = [];
  const details = [];
  const ids = [];
  const maxDur = (contest.durationMinutes + 10) * 60000;
  events.slice(0, MAX_EVENTS_PER_REQUEST).forEach((e) => {
    if (!e || typeof e !== 'object') return;
    const kind = str(e.k, 20);
    if (!EVENT_KINDS[kind] || kind === 'gap') return;
    const id = str(e.id, 40).replace(/[^\w-]/g, '');
    if (!id) return;
    let at = Number(e.t);
    if (!Number.isFinite(at) || at > t + 5000 || at < contest.startTime - 60000) at = t;
    kinds.push(kind);
    ats.push(Math.round(at));
    durs.push(int(e.d, 0, 0, maxDur));
    details.push(JSON.stringify(cleanDetail(e.x)));
    ids.push(entry.id + ':' + user.id + ':' + device + ':' + id);
  });
  if (!kinds.length) return 0;
  const rows = await q(
    `INSERT INTO events (contest_id, entry_id, user_id, device, kind, at, dur, detail, client_id)
     SELECT $1, $2, $3, $4, e.k, e.a, e.d, e.x::jsonb, e.c
       FROM unnest($5::text[], $6::bigint[], $7::int[], $8::text[], $9::text[]) AS e(k, a, d, x, c)
      WHERE (SELECT count(*) FROM events WHERE entry_id = $2) < $10
     ON CONFLICT (client_id) DO NOTHING RETURNING id`,
    [contest.id, entry.id, user.id, device, kinds, ats, durs, details, ids, MAX_EVENTS_PER_ENTRY]);
  return rows.length;
}

// ---------- the organizer's report ----------
const AWAY_MIN_MS = 2000;      // shorter absences are listed but not counted (a notification, a mis-click)

function unionMs(intervals) {
  const list = intervals.filter((x) => x[1] > x[0]).sort((a, b) => a[0] - b[0]);
  let total = 0;
  let longest = 0;
  let cur = null;
  for (const [a, b] of list) {
    if (cur && a <= cur[1]) cur[1] = Math.max(cur[1], b);
    else {
      if (cur) { total += cur[1] - cur[0]; longest = Math.max(longest, cur[1] - cur[0]); }
      cur = [a, b];
    }
  }
  if (cur) { total += cur[1] - cur[0]; longest = Math.max(longest, cur[1] - cur[0]); }
  return { total, longest };
}

export function fmtSpan(ms) {
  const s = Math.round(ms / 1000);
  if (s < 60) return s + ' s';
  const m = Math.floor(s / 60);
  if (m < 60) return m + ' min ' + (s % 60) + ' s';
  return Math.floor(m / 60) + ' h ' + (m % 60) + ' min';
}

function assess(contest, st) {
  const individual = contest.format === 'individual';
  const reasons = [];
  let pts = 0;
  if (st.awayCount > 0) {
    reasons.push('Left the contest page ' + st.awayCount + (st.awayCount === 1 ? ' time, ' : ' times, ') + fmtSpan(st.awayMs) + ' in total (longest ' + fmtSpan(st.longestAwayMs) + ')');
    pts += st.awayCount >= 8 ? 2 : st.awayCount >= 3 ? 1 : 0;
  }
  // Time not on the page, however it was noticed (reported by the page, or silence from it), counted once.
  pts += st.absentMs >= 180000 ? 3 : st.absentMs >= 60000 ? 2 : st.absentMs >= 15000 ? 1 : 0;
  if (st.copyCount > 0) { reasons.push('Tried to copy problem text ' + st.copyCount + (st.copyCount === 1 ? ' time' : ' times')); pts += 2; }
  if (st.printCount + st.keyCount > 0) { reasons.push('Print / screenshot / developer-tools shortcuts: ' + (st.printCount + st.keyCount)); pts += 1; }
  if (st.menuCount >= 3) { reasons.push('Opened the right-click menu on problems ' + st.menuCount + ' times'); pts += 1; }
  if (contest.options.integrity.fullscreen && (st.fsExitCount > 0 || st.fsDeclined)) {
    reasons.push(st.fsExitCount > 0 ? 'Left fullscreen ' + st.fsExitCount + (st.fsExitCount === 1 ? ' time (' : ' times (') + fmtSpan(st.fsOutMs) + ' outside it)' : 'Did not use fullscreen');
    pts += st.fsOutMs >= 60000 ? 2 : 1;
  }
  if (st.deviceCount > 1) {
    reasons.push('Used ' + st.deviceCount + ' devices' + (st.overlap ? ', at the same time' : ''));
    pts += individual ? (st.overlap ? 3 : 1) : (st.overlap ? 1 : 0);
  }
  if (individual && st.sharedWith.length) { reasons.push('Same device as ' + st.sharedWith.join(', ')); pts += 2; }
  if (st.gapMs >= 120000) reasons.push('No check-in from the page for ' + fmtSpan(st.gapMs) + ' (page closed, device asleep, or offline)');
  if (st.screens) { reasons.push('More than one display connected'); pts += 1; }
  if (st.smallCount > 0) { reasons.push('Window much smaller than the screen (possible split screen)'); pts += 1; }
  if (st.reloads >= 3) { reasons.push('Reloaded the page ' + st.reloads + ' times'); pts += 1; }
  if (st.pasteCount >= 3) reasons.push('Pasted into answer boxes ' + st.pasteCount + ' times');
  const level = pts >= 5 ? 'high' : pts >= 3 ? 'medium' : pts >= 1 ? 'low' : 'clear';
  return { level, points: pts, reasons };
}

const LEVEL_ORDER = { high: 3, medium: 2, low: 1, clear: 0 };

/**
 * Per participant: counts, total time away, devices, and a rough level (clear / low / medium / high) with the
 * reasons in words; plus pairs of entries that share unusually many identical wrong answers.
 */
export async function integrityReport(contest, scores, withEvents) {
  const ids = scores.map((e) => e.id);
  const events = ids.length ? await q(
    'SELECT id, entry_id, user_id, device, kind, at, dur, detail FROM events WHERE contest_id = $1 ORDER BY at, id', [contest.id]) : [];
  const presence = ids.length ? await q(
    'SELECT entry_id, user_id, device, info, first_seen, last_seen FROM presence WHERE entry_id = ANY($1::bigint[])', [ids]) : [];

  // Which accounts used each device in this contest (a shared device matters in individual rounds).
  const deviceUsers = new Map();
  presence.forEach((p) => {
    if (!deviceUsers.has(p.device)) deviceUsers.set(p.device, new Set());
    deviceUsers.get(p.device).add(p.user_id);
  });
  const userName = new Map();
  scores.forEach((e) => e.members.forEach((m) => userName.set(m.id, m.name)));

  const end = contest.endTime || now();
  const out = [];
  for (const e of scores) {
    const members = e.members.map((m) => {
      const ev = events.filter((x) => x.entry_id === e.id && x.user_id === m.id);
      const pr = presence.filter((x) => x.entry_id === e.id && x.user_id === m.id);
      const counted = (k) => ev.filter((x) => x.kind === k);
      const aways = counted('away').filter((x) => x.dur >= AWAY_MIN_MS);
      const gaps = counted('gap').concat(counted('stall').filter((x) => x.dur >= GAP_MS / 3));
      // A device that stopped checking in before the end (and before this entry finished) is a trailing gap.
      const finishedAt = e.maxRound >= contest.rounds ? e.last : null;
      const trailing = [];
      if (contest.endTime && now() > contest.endTime && pr.length) {
        const lastSeen = Math.max.apply(null, pr.map((x) => Number(x.last_seen)));
        const until = Math.min(end, finishedAt || end);
        if (until - lastSeen > GAP_MS) trailing.push([lastSeen, until]);
      }
      const awaySpans = aways.map((x) => [Number(x.at), Number(x.at) + x.dur]);
      const gapSpans = gaps.map((x) => [Number(x.at), Number(x.at) + x.dur]).concat(trailing);
      const awayUnion = unionMs(awaySpans);                      // time the page itself reported being left
      const gapUnion = unionMs(gapSpans);                        // time nothing was heard from the page at all
      const absentUnion = unionMs(awaySpans.concat(gapSpans));   // both together, overlaps counted once
      const fs = counted('fs_exit');
      const sharedWith = [];
      pr.forEach((x) => {
        (deviceUsers.get(x.device) || new Set()).forEach((uid) => {
          if (uid !== m.id) { const n = userName.get(uid) || ('user ' + uid); if (!sharedWith.includes(n)) sharedWith.push(n); }
        });
      });
      let overlap = false;
      for (let i = 0; i < pr.length; i++) {
        for (let j = i + 1; j < pr.length; j++) {
          const a = Math.max(Number(pr[i].first_seen), Number(pr[j].first_seen));
          const b = Math.min(Number(pr[i].last_seen), Number(pr[j].last_seen));
          if (b - a > 60000) overlap = true;
        }
      }
      const st = {
        awayCount: aways.length,
        hiddenCount: aways.filter((x) => x.detail && x.detail.hidden).length,
        awayMs: awayUnion.total,
        longestAwayMs: awayUnion.longest,
        gapCount: gaps.length + trailing.length,
        gapMs: gapUnion.total,
        absentMs: absentUnion.total,
        fsExitCount: fs.length,
        fsOutMs: fs.reduce((s, x) => s + x.dur, 0),
        fsDeclined: counted('fs_declined').length > 0,
        copyCount: counted('copy').length + counted('cut').length,
        pasteCount: counted('paste').length,
        menuCount: counted('menu').length,
        keyCount: counted('key').length,
        printCount: counted('print').length,
        reloads: counted('reload').length,
        smallCount: counted('small').length,
        screens: counted('screens').length > 0,
        deviceCount: pr.length,
        overlap,
        sharedWith,
        monitored: counted('start').length > 0 || pr.length > 0,
      };
      const a = assess(contest, st);
      const row = {
        userId: m.id, name: m.name, username: m.username,
        devices: pr.map((x) => ({ device: x.device, info: x.info, firstSeen: Number(x.first_seen), lastSeen: Number(x.last_seen) })),
        stats: st, level: a.level, points: a.points, reasons: a.reasons,
      };
      if (!st.monitored && contest.options.integrity.monitor && contest.startTime && now() > contest.startTime) {
        row.reasons.push('No monitoring data: this person never opened a round (or the page could not report)');
      }
      if (withEvents) {
        row.events = ev.map((x) => ({ id: x.id, kind: x.kind, label: EVENT_KINDS[x.kind] || x.kind, at: Number(x.at), dur: x.dur, device: x.device, detail: x.detail || {} }));
        trailing.forEach((g) => row.events.push({ id: 0, kind: 'gap', label: 'Stopped checking in before the end', at: g[0], dur: g[1] - g[0], device: '', detail: {} }));
      }
      return row;
    });
    const level = members.reduce((best, m) => (LEVEL_ORDER[m.level] > LEVEL_ORDER[best] ? m.level : best), 'clear');
    out.push({ entryId: e.id, name: e.name, kind: e.kind, score: e.score, rank: e.rank, level, members });
  }
  out.sort((a, b) => LEVEL_ORDER[b.level] - LEVEL_ORDER[a.level] || a.name.localeCompare(b.name));
  return {
    monitoring: contest.options.integrity.monitor,
    entries: out,
    similar: similarWrongAnswers(contest, scores),
    eventCount: events.length,
  };
}

/** Pairs of entries that gave the same WRONG answer to several problems (a classic sign of sharing answers). */
export function similarWrongAnswers(contest, scores) {
  const rows = scores.map((e) => {
    const wrong = new Map();
    Object.keys(e.rounds).forEach((r) => {
      const sub = e.rounds[r];
      sub.answers.forEach((a, i) => {
        const norm = normalizeAnswer(a);
        if (norm && !sub.correct[i]) wrong.set(r + ':' + (i + 1), { norm, raw: a });
      });
    });
    return { e, wrong };
  });
  const pairs = [];
  for (let i = 0; i < rows.length; i++) {
    for (let j = i + 1; j < rows.length; j++) {
      const shared = [];
      rows[i].wrong.forEach((v, key) => {
        const o = rows[j].wrong.get(key);
        if (o && (o.norm === v.norm || sameAnswer(o.raw, v.raw))) {
          const [round, n] = key.split(':').map(Number);
          shared.push({ round, n, answer: v.raw });
        }
      });
      if (shared.length >= 2) {
        pairs.push({
          a: rows[i].e.name, b: rows[j].e.name, aId: rows[i].e.id, bId: rows[j].e.id,
          same: shared.length, aWrong: rows[i].wrong.size, bWrong: rows[j].wrong.size, shared,
        });
      }
    }
  }
  pairs.sort((x, y) => y.same - x.same);
  return pairs.slice(0, 200);
}

/** Deletes integrity data and stale accounts according to the retention settings. */
export async function purgeExpired(settings) {
  const t = now();
  const out = { events: 0, users: 0, teams: 0 };
  const DAY = 24 * 3600 * 1000;
  if (settings.retainIntegrityDays > 0) {
    const cutoff = t - settings.retainIntegrityDays * DAY;
    const old = await q(
      `SELECT id FROM contests WHERE start_time IS NOT NULL AND start_time + duration_min::bigint * 60000 < $1`, [cutoff]);
    const ids = old.map((r) => r.id);
    if (ids.length) {
      out.events = (await q('DELETE FROM events WHERE contest_id = ANY($1::text[]) RETURNING id', [ids])).length;
      await q('DELETE FROM presence WHERE entry_id IN (SELECT id FROM entries WHERE contest_id = ANY($1::text[]))', [ids]);
    }
  }
  if (settings.retainAccountDays > 0) {
    const cutoff = t - settings.retainAccountDays * DAY;
    out.users = (await q('DELETE FROM users WHERE COALESCE(last_seen, created_at) < $1 RETURNING id', [cutoff])).length;
  }
  // Teams nobody is on and that never took part in anything are just clutter.
  out.teams = (await q(
    `DELETE FROM teams t WHERE NOT EXISTS (SELECT 1 FROM users u WHERE u.team_id = t.id)
       AND NOT EXISTS (SELECT 1 FROM entries e WHERE e.team_id = t.id) AND t.created_at < $1 RETURNING id`, [t - DAY])).length;
  return out;
}

let lastPurgeCheck = 0;
/** Runs the automatic deletion at most twice a day (triggered by ordinary page visits; there is no scheduler). */
export async function maybePurge(getSettings) {
  const t = now();
  if (t - lastPurgeCheck < 3600 * 1000) return;
  lastPurgeCheck = t;
  const HALF_DAY = 12 * 3600 * 1000;
  const rows = await q(
    `INSERT INTO meta (key, value) VALUES ('last_purge', $1::jsonb)
     ON CONFLICT (key) DO UPDATE SET value = EXCLUDED.value WHERE (meta.value)::text::bigint < $2 RETURNING key`,
    [JSON.stringify(t), t - HALF_DAY]);
  if (!rows.length) return;
  await purgeExpired(await getSettings(true));
  await q('DELETE FROM rate_limits WHERE reset_at <= $1', [t]);
}

export function __resetPurgeState() { lastPurgeCheck = 0; }
export { FORMATS };
