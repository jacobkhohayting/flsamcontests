// Result tables for spreadsheets. The same tables feed every export route: copy-and-paste, CSV and Excel files
// built on the admin page, the live =IMPORTDATA() links, and the Apps Script importer.
//
// A table is { name, title, header: [..], rows: [[..]], text: [column indexes that must stay text] }.
// Cells are plain strings, numbers or '' — never formulas.

import { q } from './db.js';
import { contestProblems, roundSlots, maxScore, FORMATS, timeInfo } from './contests.js';
import { computeScores } from './play.js';
import { integrityReport, fmtSpan, EVENT_KINDS } from './integrity.js';
import { now } from './util.js';

export const TABLES = ['scores', 'answers', 'answers_long', 'submissions', 'roster', 'integrity', 'integrity_events'];

/** "2026-11-07 14:03:22" in the given IANA time zone (default UTC). Spreadsheets read this as a date-time. */
export function fmtStamp(ms, tz) {
  if (!ms) return '';
  let parts;
  try {
    parts = new Intl.DateTimeFormat('en-CA', {
      timeZone: tz || 'UTC', year: 'numeric', month: '2-digit', day: '2-digit',
      hour: '2-digit', minute: '2-digit', second: '2-digit', hourCycle: 'h23',
    }).formatToParts(new Date(ms));
  } catch (err) {
    return fmtStamp(ms, 'UTC');
  }
  const g = (t) => (parts.find((x) => x.type === t) || {}).value || '';
  return g('year') + '-' + g('month') + '-' + g('day') + ' ' + g('hour') + ':' + g('minute') + ':' + g('second');
}

export function safeTimeZone(tz) {
  const s = String(tz || '').slice(0, 60);
  if (!s) return 'UTC';
  try { new Intl.DateTimeFormat('en-US', { timeZone: s }); return s; } catch (err) { return 'UTC'; }
}

const minutes = (ms) => Math.round(ms / 600) / 100;

export async function buildTables(contest, opts) {
  const tz = safeTimeZone(opts && opts.tz);
  const want = new Set((opts && opts.tables) || TABLES);
  const problems = await contestProblems(contest.id, true);
  const scores = await computeScores(contest, problems);
  const teamBased = FORMATS[contest.format].team;
  const multi = contest.rounds > 1;
  const total = maxScore(contest, problems);
  const who = teamBased ? 'Team' : 'Name';
  const slotLabel = (r, n) => (multi ? 'R' + r + ' P' + n : 'P' + n);
  const allSlots = [];
  for (let r = 1; r <= contest.rounds; r++) roundSlots(contest, problems, r).forEach((s) => allSlots.push(s));
  const tables = {};

  if (want.has('scores')) {
    const header = ['Rank', who];
    if (teamBased) header.push('Members'); else header.push('Username', 'Team');
    header.push('Score', 'Out of', 'Correct answers');
    if (multi) { header.push('Rounds submitted'); for (let r = 1; r <= contest.rounds; r++) header.push('Round ' + r); }
    header.push(multi ? 'Last submission' : 'Submitted at', 'Minutes used');
    const rows = scores.map((e) => {
      const row = [e.rank, e.name];
      if (teamBased) row.push(e.members.map((m) => m.name).join(', ')); else row.push(e.username, e.team);
      row.push(e.score, total, e.correct);
      if (multi) {
        row.push(Object.keys(e.rounds).length);
        for (let r = 1; r <= contest.rounds; r++) row.push(e.rounds[r] ? e.rounds[r].points : '');
      }
      row.push(fmtStamp(e.last, tz), e.last && contest.startTime ? minutes(e.last - contest.startTime) : '');
      return row;
    });
    tables.scores = { name: 'scores', title: 'Scores', header, rows, text: teamBased ? [1, 2] : [1, 2, 3] };
  }

  if (want.has('answers')) {
    const header = [who, 'Score'];
    const text = [0];
    allSlots.forEach((s) => { text.push(header.length); header.push(slotLabel(s.round, s.n) + ' answer'); header.push(slotLabel(s.round, s.n) + ' correct'); });
    const rows = scores.map((e) => {
      const row = [e.name, e.score];
      allSlots.forEach((s) => {
        const sub = e.rounds[s.round];
        row.push(sub ? (sub.answers[s.n - 1] || '') : '');
        row.push(sub ? (sub.correct[s.n - 1] ? 1 : 0) : '');
      });
      return row;
    });
    const keyRow = ['(accepted answers)', ''];
    allSlots.forEach((s) => { keyRow.push(s.answers); keyRow.push(s.points); });
    tables.answers = { name: 'answers', title: 'Answers', header, rows: [keyRow].concat(rows), text };
  }

  if (want.has('answers_long')) {
    const header = [who, 'Round', 'Problem', 'Answer', 'Correct', 'Points earned', 'Points possible', 'Accepted answers', 'Graded'];
    const rows = [];
    scores.forEach((e) => {
      allSlots.forEach((s) => {
        const sub = e.rounds[s.round];
        if (!sub) return;
        const i = s.n - 1;
        const manual = sub.manual && sub.manual[i] != null;
        rows.push([e.name, s.round, s.n, sub.answers[i] || '', sub.correct[i] ? 1 : 0, sub.correct[i] ? s.points : 0, s.points, s.answers, manual ? 'by organizer' : 'automatic']);
      });
    });
    tables.answers_long = { name: 'answers_long', title: 'Answers (one per row)', header, rows, text: [0, 3, 7] };
  }

  if (want.has('submissions')) {
    const header = ['Time', 'Minutes into contest', who, 'Round', 'Submitted by', 'How'];
    const text = [2, 4];
    for (let i = 1; i <= contest.perRound; i++) { text.push(header.length); header.push('Answer ' + i); }
    for (let i = 1; i <= contest.perRound; i++) header.push('Correct ' + i);
    header.push('Points');
    const rows = [];
    scores.forEach((e) => {
      Object.keys(e.rounds).map(Number).sort((a, b) => a - b).forEach((r) => {
        const sub = e.rounds[r];
        const by = e.members.find((m) => m.id === sub.by);
        const row = [fmtStamp(sub.at, tz), contest.startTime ? minutes(sub.at - contest.startTime) : '', e.name, r,
          by ? by.name : '', sub.final ? 'automatic (time ran out)' : 'submitted'];
        for (let i = 0; i < contest.perRound; i++) row.push(sub.answers[i] || '');
        for (let i = 0; i < contest.perRound; i++) row.push(sub.correct[i] ? 1 : 0);
        row.push(sub.points);
        rows.push(row);
      });
    });
    rows.sort((a, b) => String(a[0]).localeCompare(String(b[0])));
    tables.submissions = { name: 'submissions', title: 'Submissions', header, rows, text };
  }

  if (want.has('roster')) {
    const header = ['Name', 'Username', 'Email', teamBased ? 'Team' : 'Team (if any)', 'Agreed to rules at', 'Score', 'Rank'];
    const rows = [];
    scores.forEach((e) => {
      e.members.forEach((m) => {
        rows.push([m.name, m.username, m.email, teamBased ? e.name : e.team, fmtStamp(m.pledgedAt, tz), e.score, e.rank]);
      });
    });
    rows.sort((a, b) => String(a[3]).localeCompare(String(b[3])) || String(a[0]).localeCompare(String(b[0])));
    tables.roster = { name: 'roster', title: 'Roster', header, rows, text: [0, 1, 2, 3] };
  }

  if (want.has('integrity') || want.has('integrity_events')) {
    const report = await integrityReport(contest, scores, want.has('integrity_events'));
    if (want.has('integrity')) {
      const header = [who, 'Person', 'Username', 'Level', 'Times away', 'Time away', 'Longest away', 'Seconds away', 'Copy attempts', 'Pastes',
        'Fullscreen exits', 'Blocked shortcuts', 'Devices', 'Reloads', 'What was noticed'];
      const rows = [];
      report.entries.forEach((e) => {
        e.members.forEach((m) => {
          const s = m.stats;
          rows.push([e.name, m.name, m.username, m.level, s.awayCount, fmtSpan(s.awayMs), fmtSpan(s.longestAwayMs), Math.round(s.awayMs / 1000),
            s.copyCount, s.pasteCount, s.fsExitCount, s.keyCount + s.printCount, s.deviceCount, s.reloads, m.reasons.join('; ')]);
        });
      });
      tables.integrity = { name: 'integrity', title: 'Integrity summary', header, rows, text: [0, 1, 2, 14] };
    }
    if (want.has('integrity_events')) {
      const header = ['Time', 'Minutes into contest', who, 'Person', 'What happened', 'Seconds', 'Details', 'Device'];
      const rows = [];
      report.entries.forEach((e) => {
        e.members.forEach((m) => {
          (m.events || []).forEach((ev) => {
            const d = ev.detail || {};
            const bits = [];
            if (ev.kind === 'away') bits.push(d.hidden ? 'tab hidden or window minimized' : 'another window was active');
            if (d.combo) bits.push(d.combo);
            if (d.len) bits.push(d.len + ' characters');
            if (d.where) bits.push(d.where);
            if (d.blocked) bits.push('blocked');
            rows.push([fmtStamp(ev.at, tz), contest.startTime ? minutes(ev.at - contest.startTime) : '', e.name, m.name,
              EVENT_KINDS[ev.kind] || ev.label || ev.kind, ev.dur ? Math.round(ev.dur / 100) / 10 : '', bits.join(', '), ev.device]);
          });
        });
      });
      rows.sort((a, b) => String(a[0]).localeCompare(String(b[0])));
      tables.integrity_events = { name: 'integrity_events', title: 'Integrity events', header, rows, text: [2, 3, 6, 7] };
    }
  }
  return { tables, meta: { contest: contest.id, title: contest.title, format: contest.format, generatedAt: fmtStamp(now(), tz), timeZone: tz, state: timeInfo(contest).state } };
}

/** RFC 4180 CSV. */
export function toCsv(table) {
  const cell = (v) => {
    const s = v == null ? '' : String(v);
    return /[",\r\n]/.test(s) ? '"' + s.replace(/"/g, '""') + '"' : s;
  };
  return [table.header].concat(table.rows).map((r) => r.map(cell).join(',')).join('\r\n') + '\r\n';
}

/** Used by the roster export of all accounts (not tied to a contest). */
export async function peopleTable(tz) {
  const zone = safeTimeZone(tz);
  const rows = await q(
    `SELECT u.name, u.username, u.email, t.name AS team, t.code, u.created_at, u.created_by, u.last_seen
       FROM users u LEFT JOIN teams t ON t.id = u.team_id ORDER BY t.name NULLS LAST, u.name`);
  return {
    name: 'people', title: 'People',
    header: ['Name', 'Username', 'Email', 'Team', 'Team code', 'Account created', 'Created by', 'Last seen'],
    rows: rows.map((r) => [r.name, r.username, r.email, r.team || '', r.code || '', fmtStamp(Number(r.created_at), zone), r.created_by === 'admin' ? 'organizer' : 'self', fmtStamp(Number(r.last_seen), zone)]),
    text: [0, 1, 2, 3, 4],
  };
}
