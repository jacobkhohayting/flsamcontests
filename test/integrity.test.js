import { test, after } from 'node:test';
import assert from 'node:assert/strict';
import { api, ok, admin, adminOk, openSignup, newUser, newContest, cleanup, setClock, now, q, exportCsv } from './helper.js';

after(cleanup);
const MIN = 60000;
let ann, ben, cat;

test('setup', async () => {
  await openSignup();
  ann = await newUser('ann', 'Ann A');
  ben = await newUser('ben', 'Ben B');
  cat = await newUser('cat', 'Cat C');
});

test('events are stored once, cleaned up, and only while monitoring applies', async () => {
  const id = await newContest({ title: 'Mon', format: 'individual', perRound: 3, durationMinutes: 30 }, 2 * MIN);
  await ok('enter', { token: ann.token, contest: id, pledge: true });
  // before the start: nothing is recorded
  await ok('draft', { token: ann.token, contest: id, round: 1, device: 'devA', events: [{ id: 'e0', k: 'away', t: now(), d: 5000 }] });
  assert.equal((await q('SELECT count(*)::int AS n FROM events'))[0].n, 0);
  assert.equal((await q('SELECT count(*)::int AS n FROM presence'))[0].n, 0);
  setClock(3 * MIN);
  const t0 = now();
  const events = [
    { id: 'e1', k: 'start', t: t0, x: { fs: true, ua: 'Chrome/Windows <script>', evil: 'dropped' } },
    { id: 'e2', k: 'away', t: t0 + 1000, d: 12000, x: { hidden: true } },
    { id: 'e3', k: 'copy', t: t0 + 20000, x: { blocked: true, where: 'problem' } },
    { id: 'e4', k: 'paste', t: t0 + 21000, x: { len: 12, text: 'never stored' } },
    { id: 'e5', k: 'hack', t: t0 },                           // unknown kind: dropped
    { id: 'e6', k: 'gap', t: t0, d: 999999 },                 // only the server may log gaps
    { k: 'away', t: t0 },                                     // no id: dropped
    { id: 'e7', k: 'away', t: t0 + 10 * 24 * 3600000, d: 99999999999 },   // absurd values are clamped
    'nonsense', null,
  ];
  await ok('draft', { token: ann.token, contest: id, round: 1, device: 'devA', info: 'Chrome/Windows', events });
  await ok('draft', { token: ann.token, contest: id, round: 1, device: 'devA', events });   // re-sent after a hiccup
  const rows = await q('SELECT kind, at, dur, detail, device, user_id FROM events ORDER BY id');
  assert.deepEqual(rows.map((r) => r.kind), ['start', 'away', 'copy', 'paste', 'away']);
  assert.deepEqual(rows[0].detail, { fs: true, ua: 'Chrome/Windows script' });
  assert.deepEqual(rows[3].detail, { len: 12 });
  assert.equal(rows[4].dur, 40 * MIN);
  assert.ok(Math.abs(rows[4].at - now()) < 5000);
  assert.equal(rows[0].user_id, ann.id);
  const pres = await q('SELECT device, info FROM presence');
  assert.deepEqual(pres, [{ device: 'devA', info: 'Chrome/Windows' }]);
  // monitoring switched off for a contest: nothing is stored at all
  const off = await newContest({ title: 'No mon', format: 'individual', perRound: 2, options: { integrity: { monitor: false } } }, -MIN);
  await ok('enter', { token: ann.token, contest: off, pledge: true });
  await ok('draft', { token: ann.token, contest: off, round: 1, device: 'devA', events: [{ id: 'x1', k: 'away', t: now(), d: 5000 }] });
  assert.equal((await q('SELECT count(*)::int AS n FROM events WHERE contest_id = $1', [off]))[0].n, 0);
  assert.equal((await q('SELECT count(*)::int AS n FROM presence p JOIN entries e ON e.id = p.entry_id WHERE e.contest_id = $1', [off]))[0].n, 0);
  setClock(0);
});

test('report: levels, reasons, gaps, devices, shared devices, similar wrong answers', async () => {
  const id = await newContest({ title: 'Report', format: 'individual', perRound: 6, durationMinutes: 30, options: { integrity: { fullscreen: true } } }, -MIN);
  for (const u of [ann, ben, cat]) await ok('enter', { token: u.token, contest: id, pledge: true });
  const t0 = now();
  setClock(4 * MIN);            // the events below are reported a few minutes after they happened
  const send = (u, device, events) => ok('draft', { token: u.token, contest: id, round: 1, device, events });
  // Ann: well-behaved, one tiny blur
  await send(ann, 'devA', [{ id: 'a1', k: 'start', t: t0 }, { id: 'a2', k: 'away', t: t0 + 1000, d: 800, x: { hidden: false } }]);
  // Ben: away a lot, copies, leaves fullscreen, second device at the same time
  await send(ben, 'devB', [
    { id: 'b1', k: 'start', t: t0 },
    { id: 'b2', k: 'away', t: t0 + 10000, d: 40000, x: { hidden: true } },
    { id: 'b3', k: 'away', t: t0 + 30000, d: 40000, x: { hidden: false } },   // overlaps the first: 60 s in total, not 80
    { id: 'b4', k: 'away', t: t0 + 120000, d: 5000, x: { hidden: true } },
    { id: 'b5', k: 'copy', t: t0 + 130000, x: { blocked: true } },
    { id: 'b6', k: 'fs_exit', t: t0 + 140000, d: 70000 },
    { id: 'b7', k: 'key', t: t0 + 150000, x: { combo: 'PrintScreen' } },
  ]);
  await send(ben, 'devB2', []);
  // Cat: on Ben's second device (shared), and silent for a long while
  await send(cat, 'devB2', [{ id: 'c1', k: 'start', t: t0 }]);
  setClock(4 * MIN + 80000);
  await send(ben, 'devB', []);
  await send(ben, 'devB2', []);
  setClock(12 * MIN);
  await send(cat, 'devB2', []);            // 8 minutes of silence → gap
  // answers: Ben and Cat share three identical wrong answers
  await ok('submit', { token: ann.token, contest: id, round: 1, answers: ['11', '12', '13', '14', '15', '16'] });
  await ok('submit', { token: ben.token, contest: id, round: 1, answers: ['11', '99', '98', ' 97', '15', ''] });
  await ok('submit', { token: cat.token, contest: id, round: 1, answers: ['0', '99', '98', '97.0', '', ''] });

  const rep = await adminOk('admin.integrity', { contest: id });
  assert.equal(rep.monitoring, true);
  const by = (name) => rep.entries.find((e) => e.name === name).members[0];
  assert.equal(rep.entries[0].name, 'Ben B', 'most concerning first');
  const A = by('Ann A');
  assert.equal(A.level, 'clear');
  assert.equal(A.stats.awayCount, 0, 'sub-2-second blips are not counted');
  assert.equal(A.events.length, 2, '...but they are still listed');
  const B = by('Ben B');
  assert.equal(B.level, 'high');
  assert.equal(B.stats.awayCount, 3);
  assert.equal(B.stats.hiddenCount, 2);
  assert.equal(B.stats.awayMs, 65000);
  assert.equal(B.stats.longestAwayMs, 60000);
  assert.equal(B.stats.copyCount, 1);
  assert.equal(B.stats.fsExitCount, 1);
  assert.equal(B.stats.keyCount, 1);
  assert.equal(B.stats.deviceCount, 2);
  assert.equal(B.stats.overlap, true);
  assert.deepEqual(B.stats.sharedWith, ['Cat C']);
  assert.ok(B.reasons.some((r) => /Left the contest page 3 times, 1 min 5 s in total \(longest 1 min 0 s\)/.test(r)), B.reasons.join(' | '));
  assert.ok(B.reasons.some((r) => /copy/.test(r)));
  assert.ok(B.reasons.some((r) => /Left fullscreen 1 time/.test(r)));
  assert.ok(B.reasons.some((r) => /Used 2 devices, at the same time/.test(r)));
  assert.ok(B.reasons.some((r) => /Same device as Cat C/.test(r)));
  const C = by('Cat C');
  assert.equal(C.stats.gapCount, 1);
  assert.ok(C.stats.gapMs >= 7.9 * MIN && C.stats.gapMs <= 8.1 * MIN);
  assert.ok(C.reasons.some((r) => /No check-in from the page for 8 min/.test(r)), C.reasons.join(' | '));
  assert.equal(C.stats.awayCount, 0);
  assert.equal(C.stats.absentMs, C.stats.gapMs);
  assert.ok(['medium', 'high'].includes(C.level), C.level);
  assert.ok(C.events.some((e) => e.kind === 'gap'));
  // similar wrong answers
  assert.equal(rep.similar.length, 1);
  assert.deepEqual([rep.similar[0].a, rep.similar[0].b, rep.similar[0].same], ['Ben B', 'Cat C', 3]);
  assert.deepEqual(rep.similar[0].shared.map((s) => s.n), [2, 3, 4]);
  setClock(0);
});

test('a device that stops checking in before the end shows up as a trailing gap', async () => {
  const id = await newContest({ title: 'Trailing', format: 'individual', perRound: 2, durationMinutes: 20 }, -MIN);
  await ok('enter', { token: ann.token, contest: id, pledge: true });
  await ok('enter', { token: ben.token, contest: id, pledge: true });
  await ok('draft', { token: ann.token, contest: id, round: 1, device: 'devA' });
  await ok('draft', { token: ben.token, contest: id, round: 1, device: 'devB' });
  setClock(MIN);
  await ok('draft', { token: ben.token, contest: id, round: 1, device: 'devB' });
  await ok('submit', { token: ben.token, contest: id, round: 1, answers: ['11', '12'] });   // Ben finished: no gap for him
  setClock(25 * MIN);
  const rep = await adminOk('admin.integrity', { contest: id });
  const A = rep.entries.find((e) => e.name === 'Ann A').members[0];
  const B = rep.entries.find((e) => e.name === 'Ben B').members[0];
  assert.ok(A.stats.gapMs > 17 * MIN, 'Ann vanished 19 minutes before the end');
  assert.ok(A.events.some((e) => /Stopped checking in/.test(e.label)));
  assert.equal(B.stats.gapMs, 0);
  setClock(0);
});

test('team rounds: several devices and shared devices are normal there', async () => {
  await ok('team.create', { token: ann.token, name: 'Owls' });
  const code = (await ok('me', { token: ann.token })).team.code;
  await ok('team.join', { token: ben.token, code });
  const id = await newContest({ title: 'Team mon', format: 'team', perRound: 2, durationMinutes: 20 }, -MIN);
  await ok('enter', { token: ann.token, contest: id, pledge: true });
  await ok('enter', { token: ben.token, contest: id, pledge: true });
  await ok('draft', { token: ann.token, contest: id, round: 1, device: 'devA', events: [{ id: 's', k: 'start', t: now() }] });
  await ok('draft', { token: ben.token, contest: id, round: 1, device: 'devA', events: [{ id: 's', k: 'start', t: now() }, { id: 'p', k: 'paste', t: now(), x: { len: 3 } }] });
  const rep = await adminOk('admin.integrity', { contest: id });
  assert.equal(rep.entries.length, 1);
  assert.equal(rep.entries[0].members.length, 2);
  assert.equal(rep.entries[0].level, 'clear');
  assert.equal(rep.entries[0].members.find((m) => m.name === 'Ben B').stats.pasteCount, 1);
});

test('retention: integrity logs and unused accounts are deleted on schedule', async () => {
  await adminOk('admin.settings.save', { settings: { retainIntegrityDays: 30, retainAccountDays: 365 } });
  const before = (await q('SELECT count(*)::int AS n FROM events'))[0].n;
  assert.ok(before > 0);
  const DAY = 24 * 3600 * 1000;
  setClock(29 * DAY);
  let r = await adminOk('admin.purge');
  assert.equal(r.removed.events, 0);
  setClock(31 * DAY);
  r = await adminOk('admin.purge');
  assert.equal(r.removed.events, before);
  assert.equal((await q('SELECT count(*)::int AS n FROM presence'))[0].n, 0);
  assert.equal((await q('SELECT count(*)::int AS n FROM submissions'))[0].n > 0, true, 'results are kept');
  // accounts: Cat stays active, the others do not log in for a year
  setClock(200 * DAY);
  await ok('login', { username: 'cat', password: 'secret12' });
  setClock(366 * DAY);
  const ov = await adminOk('admin.overview');
  assert.equal(ov.accountsExpiringSoon, 2);
  r = await adminOk('admin.purge');
  assert.equal(r.removed.users, 2);
  assert.equal((await api('login', { username: 'ann', password: 'secret12' })).ok, false);
  await ok('login', { username: 'cat', password: 'secret12' });
  // "0" switches automatic deletion off
  await adminOk('admin.settings.save', { settings: { retainAccountDays: 0 } });
  setClock(2000 * DAY);
  assert.equal((await adminOk('admin.purge')).removed.users, 0);
  setClock(0);
});

test('the automatic purge runs from ordinary visits, at most twice a day', async () => {
  await adminOk('admin.settings.save', { settings: { retainAccountDays: 365 } });
  const DAY = 24 * 3600 * 1000;
  const integrity = await import('../server/integrity.js');
  const u = await newUser('sleepy');
  setClock(400 * DAY);
  integrity.__resetPurgeState();
  await ok('status');
  assert.equal((await q('SELECT count(*)::int AS n FROM users WHERE id = $1', [u.id]))[0].n, 0);
  const stamp = (await q("SELECT value FROM meta WHERE key = 'last_purge'"))[0].value;
  integrity.__resetPurgeState();
  await ok('status');
  assert.equal((await q("SELECT value FROM meta WHERE key = 'last_purge'"))[0].value, stamp, 'not again within 12 hours');
  setClock(0);
});
