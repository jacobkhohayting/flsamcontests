import { test, after } from 'node:test';
import assert from 'node:assert/strict';
import { api, ok, admin, adminOk, openSignup, newUser, newContest, cleanup, setClock, now, q, exportCsv } from './helper.js';
import { toCsv, fmtStamp, safeTimeZone } from '../server/exports.js';

after(cleanup);
const MIN = 60000;

test('time stamps and CSV quoting', () => {
  assert.equal(fmtStamp(Date.UTC(2026, 10, 7, 19, 3, 22), 'America/New_York'), '2026-11-07 14:03:22');
  assert.equal(fmtStamp(Date.UTC(2026, 10, 7, 0, 3, 22), 'UTC'), '2026-11-07 00:03:22');
  assert.equal(fmtStamp(0, 'UTC'), '');
  assert.equal(safeTimeZone('Not/AZone'), 'UTC');
  assert.equal(safeTimeZone('Europe/Berlin'), 'Europe/Berlin');
  assert.equal(toCsv({ header: ['a', 'b'], rows: [['x,y', 'he said "hi"'], ['line\nbreak', 5], [null, '']] }),
    'a,b\r\n"x,y","he said ""hi"""\r\n"line\nbreak",5\r\n,\r\n');
});

test('tables for a guts round and an individual round', async () => {
  await openSignup();
  const ann = await newUser('ann', 'Ann A');
  const ben = await newUser('ben', 'Ben B');
  const cat = await newUser('cat', 'Cat C');
  await ok('team.create', { token: ann.token, name: 'Owls, "the" best' });
  const code = (await ok('me', { token: ann.token })).team.code;
  await ok('team.join', { token: ben.token, code });
  await ok('team.create', { token: cat.token, name: '=HYPERLINK("http://evil")' });

  const guts = await newContest({ title: 'Guts X', format: 'guts', rounds: 2, perRound: 2, durationMinutes: 30 }, -MIN);
  for (const u of [ann, ben, cat]) await ok('enter', { token: u.token, contest: guts, pledge: true });
  await ok('submit', { token: ann.token, contest: guts, round: 1, answers: ['11', '1/2'] });
  await ok('submit', { token: ben.token, contest: guts, round: 2, answers: ['21', '22'] });
  await ok('draft', { token: cat.token, contest: guts, round: 1, device: 'devC', changes: { 0: { v: '11', t: now() } }, events: [{ id: 'e', k: 'away', t: now(), d: 30000, x: { hidden: true } }] });
  setClock(40 * MIN);

  const ex = await adminOk('admin.export', { contest: guts, tz: 'America/New_York' });
  assert.deepEqual(Object.keys(ex.tables), ['scores', 'answers', 'answers_long', 'submissions', 'roster', 'integrity', 'integrity_events']);
  const sc = ex.tables.scores;
  assert.deepEqual(sc.header, ['Rank', 'Team', 'Members', 'Score', 'Out of', 'Correct answers', 'Rounds submitted', 'Round 1', 'Round 2', 'Last submission', 'Minutes used']);
  assert.deepEqual(sc.rows[0].slice(0, 9), [1, 'Owls, "the" best', 'Ann A, Ben B', 5, 6, 3, 2, 1, 4]);
  assert.deepEqual(sc.rows[1].slice(0, 9), [2, '=HYPERLINK("http://evil")', 'Cat C', 1, 6, 1, 1, 1, '']);
  assert.match(sc.rows[0][9], /^\d{4}-\d\d-\d\d \d\d:\d\d:\d\d$/);
  assert.equal(typeof sc.rows[0][10], 'number');
  const an = ex.tables.answers;
  assert.deepEqual(an.header, ['Team', 'Score', 'R1 P1 answer', 'R1 P1 correct', 'R1 P2 answer', 'R1 P2 correct', 'R2 P1 answer', 'R2 P1 correct', 'R2 P2 answer', 'R2 P2 correct']);
  assert.deepEqual(an.rows[0], ['(accepted answers)', '', '11', 1, '12', 1, '21', 2, '22', 2]);
  assert.deepEqual(an.rows[1], ['Owls, "the" best', 5, '11', 1, '1/2', 0, '21', 1, '22', 1]);
  assert.deepEqual(an.text, [0, 2, 4, 6, 8]);
  assert.equal(ex.tables.answers_long.rows.length, 6);
  assert.deepEqual(ex.tables.answers_long.rows[1], ['Owls, "the" best', 1, 2, '1/2', 0, 0, 1, '12', 'automatic']);
  const sub = ex.tables.submissions;
  assert.equal(sub.rows.length, 3);
  assert.equal(sub.rows.find((r) => r[2] !== 'Owls, "the" best')[5], 'automatic (time ran out)');
  assert.equal(sub.rows.find((r) => r[3] === 2)[4], 'Ben B');
  assert.deepEqual(ex.tables.roster.rows.map((r) => [r[0], r[1], r[3]]), [['Cat C', 'cat', '=HYPERLINK("http://evil")'], ['Ann A', 'ann', 'Owls, "the" best'], ['Ben B', 'ben', 'Owls, "the" best']]);
  const integ = ex.tables.integrity;
  const catRow = integ.rows.find((r) => r[1] === 'Cat C');
  assert.equal(catRow[4], 1);
  assert.equal(catRow[5], '30 s');
  assert.match(catRow[14], /No check-in from the page for 2\d min/, 'she typed one answer and was never heard from again');
  assert.deepEqual(ex.tables.integrity_events.rows.map((r) => r[4]).sort(), ['Left the contest page', 'No check-in from this device']);
  assert.equal(ex.meta.timeZone, 'America/New_York');
  // a subset
  const only = await adminOk('admin.export', { contest: guts, tables: ['scores', 'bogus'] });
  assert.deepEqual(Object.keys(only.tables), ['scores']);

  // individual
  const ind = await newContest({ title: 'Ind X', format: 'individual', perRound: 2, durationMinutes: 30 }, -MIN);
  await ok('enter', { token: ann.token, contest: ind, pledge: true });
  await ok('submit', { token: ann.token, contest: ind, round: 1, answers: ['11', '12'] });
  const ix = await adminOk('admin.export', { contest: ind });
  assert.deepEqual(ix.tables.scores.header, ['Rank', 'Name', 'Username', 'Team', 'Score', 'Out of', 'Correct answers', 'Submitted at', 'Minutes used']);
  assert.deepEqual(ix.tables.scores.rows[0].slice(0, 7), [1, 'Ann A', 'ann', 'Owls, "the" best', 2, 2, 2]);
  assert.deepEqual(ix.tables.answers.header.slice(0, 4), ['Name', 'Score', 'P1 answer', 'P1 correct']);

  // people
  const pe = await adminOk('admin.export', { people: true });
  assert.equal(pe.tables.people.rows.length, 3);
  assert.deepEqual(pe.tables.people.header.slice(0, 5), ['Name', 'Username', 'Email', 'Team', 'Team code']);

  // the CSV link gives the same data
  const key = (await adminOk('admin.settings.save', { exportKey: 'new' })).settings.exportKey;
  const csv = await exportCsv(new URLSearchParams('export=scores&contest=' + guts + '&key=' + key), { ip: '1.2.3.4' });
  const lines = csv.text.trim().split('\r\n');
  assert.equal(lines.length, 3);
  assert.match(lines[1], /^1,"Owls, ""the"" best","Ann A, Ben B",5,6,3,2,1,4,/);
  // exports need the admin login
  assert.equal((await api('admin.export', { contest: guts })).auth, true);
  setClock(0);
});

test('the JSON export for the Apps Script importer carries every table', async () => {
  const s = (await adminOk('admin.settings.save', { exportKey: 'new' })).settings;
  const id = await newContest({ title: 'Json export', format: 'individual', perRound: 2 }, -60000);
  const params = (o) => new URLSearchParams(Object.assign({ contest: id, key: s.exportKey }, o));
  const all = await exportCsv(params({ export: 'all', format: 'json' }), { ip: '10.9.9.1' });
  assert.equal(all.status, 200);
  assert.equal(all.json, true);
  const data = JSON.parse(all.text);
  assert.deepEqual(Object.keys(data.tables).sort(), ['answers', 'answers_long', 'integrity', 'integrity_events', 'roster', 'scores', 'submissions']);
  assert.equal(data.meta.contest, id);
  const one = await exportCsv(params({ export: 'scores', format: 'json' }), { ip: '10.9.9.1' });
  assert.deepEqual(Object.keys(JSON.parse(one.text).tables), ['scores']);
  // "all" only exists as JSON, and a wrong key is refused in both forms
  assert.equal((await exportCsv(params({ export: 'all' }), { ip: '10.9.9.1' })).status, 404);
  assert.equal((await exportCsv(new URLSearchParams({ contest: id, key: 'wrong', export: 'all', format: 'json' }), { ip: '10.9.9.2' })).status, 403);
});
