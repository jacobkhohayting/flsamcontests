import { test, after } from 'node:test';
import assert from 'node:assert/strict';
import http from 'node:http';
import { api, ok, admin, adminOk, openSignup, newUser, newContest, cleanup, setClock, now, q, exportCsv } from './helper.js';

after(cleanup);
const MIN = 60000;

test('overview on a fresh site lists what is left to do', async () => {
  const ov = await adminOk('admin.overview');
  assert.equal(ov.database, 'DATABASE_URL');
  assert.equal(ov.contests.length, 0);
  assert.ok(ov.todo.some((t) => /contact/i.test(t)));
  assert.ok(ov.todo.some((t) => /first contest/i.test(t)));
  assert.equal(ov.settings.signup, 'code');
  assert.deepEqual(ov.formats.map((f) => f.id), ['guts', 'team', 'individual']);
});

test('creating, editing, duplicating and deleting contests', async () => {
  assert.match((await admin('admin.contest.save', { data: { title: 'X', format: 'relay' } })).error, /format/);
  assert.match((await admin('admin.contest.save', { data: { title: ' ', format: 'guts' } })).error, /title/);
  const a = await adminOk('admin.contest.save', { data: { title: 'Fall Guts 2026!', format: 'guts', rounds: 4, perRound: 2, durationMinutes: 45 } });
  assert.equal(a.id, 'fall-guts-2026');
  const b = await adminOk('admin.contest.save', { data: { title: 'Fall Guts 2026', format: 'team' } });
  assert.equal(b.id, 'fall-guts-2026-2');
  assert.match((await admin('admin.contest.save', { data: { title: 'Y', format: 'team', id: 'fall-guts-2026' } })).error, /already a contest/);
  let g = await adminOk('admin.contest.get', { contest: a.id });
  assert.equal(g.contest.listed, false, 'new contests start hidden');
  assert.equal(g.contest.state, 'unscheduled');
  assert.equal(g.problems.length, 8);
  assert.equal(g.contest.options.liveLeaderboard, true);
  assert.equal(g.contest.options.results.mode, 'auto');
  assert.ok(g.warnings.some((w) => /no text/.test(w)));
  assert.ok(g.warnings.some((w) => /No start time/.test(w)));
  assert.ok(g.warnings.some((w) => /Hidden/.test(w)));
  const t = (await adminOk('admin.contest.get', { contest: b.id })).contest;
  assert.equal(t.rounds, 1);
  assert.equal(t.perRound, 10);
  assert.equal(t.options.results.mode, 'manual');
  assert.equal(t.options.liveLeaderboard, false);

  // edit: partial updates keep everything else
  await adminOk('admin.contest.save', { contest: a.id, data: { title: 'Fall Guts', passcode: 'boo', listed: true, startTime: '2030-01-05T14:00:00-05:00',
    options: { integrity: { fullscreen: true, keyboardLock: true }, results: { audience: 'public' } }, rules: 'No calculators.' } });
  g = await adminOk('admin.contest.get', { contest: a.id });
  assert.equal(g.contest.title, 'Fall Guts');
  assert.equal(g.contest.passcode, 'boo');
  assert.equal(g.contest.startTime, Date.parse('2030-01-05T19:00:00Z'));
  assert.equal(g.contest.durationMinutes, 45);
  assert.equal(g.contest.options.integrity.fullscreen, true);
  assert.equal(g.contest.options.integrity.keyboardLock, true);
  assert.equal(g.contest.options.integrity.monitor, true);
  assert.equal(g.contest.options.results.audience, 'public');
  assert.equal(g.contest.options.results.mode, 'auto');
  assert.equal(g.contest.rules, 'No calculators.');
  await adminOk('admin.contest.save', { contest: a.id, data: { format: 'individual', options: { integrity: { fullscreen: false } } } });
  g = await adminOk('admin.contest.get', { contest: a.id });
  assert.equal(g.contest.format, 'guts', 'the format of an existing contest cannot change');
  assert.equal(g.contest.options.integrity.keyboardLock, false, 'keyboard lock needs fullscreen');
  assert.match((await admin('admin.contest.save', { contest: a.id, data: { startTime: 'tomorrow-ish' } })).error, /valid date/);
  await adminOk('admin.contest.save', { contest: a.id, data: { startTime: null } });
  assert.equal((await adminOk('admin.contest.get', { contest: a.id })).contest.state, 'unscheduled');

  // shrinking asks before deleting written problems
  await adminOk('admin.problem.save', { contest: a.id, problem: { round: 4, n: 2, body: 'Last one', answers: '7', points: 9 } });
  await adminOk('admin.problem.save', { contest: a.id, problem: { round: 1, n: 1, body: 'First', answers: '1' } });
  const shrink = await admin('admin.contest.save', { contest: a.id, data: { rounds: 3 } });
  assert.equal(shrink.needConfirm, 'shrink');
  assert.equal(shrink.count, 1);
  await adminOk('admin.contest.save', { contest: a.id, data: { rounds: 3 }, confirmShrink: true });
  g = await adminOk('admin.contest.get', { contest: a.id });
  assert.equal(g.problems.length, 6);
  assert.equal(g.problems[0].body, 'First');
  assert.equal((await q('SELECT count(*)::int AS n FROM problems WHERE contest_id = $1', [a.id]))[0].n, 1);

  // duplicate: same problems and settings, hidden, unscheduled, no participants
  const dup = await adminOk('admin.contest.duplicate', { contest: a.id, title: 'Fall Guts (practice)' });
  const dg = await adminOk('admin.contest.get', { contest: dup.id });
  assert.equal(dg.contest.listed, false);
  assert.equal(dg.contest.startTime, null);
  assert.equal(dg.problems[0].body, 'First');
  assert.equal(dg.contest.rules, 'No calculators.');

  // delete needs the id typed
  assert.equal((await admin('admin.contest.delete', { contest: dup.id })).needConfirm, 'delete');
  await adminOk('admin.contest.delete', { contest: dup.id, confirm: dup.id });
  assert.equal((await admin('admin.contest.get', { contest: dup.id })).gone, true);
});

test('"start in N seconds" and "end now"', async () => {
  const id = await newContest({ title: 'Quick start', format: 'individual', perRound: 2 });
  await adminOk('admin.contest.save', { contest: id, data: { startIn: 30 } });
  let c = (await adminOk('admin.contest.get', { contest: id })).contest;
  assert.ok(Math.abs(c.startTime - (now() + 30000)) < 2000);
  assert.match((await admin('admin.contest.save', { contest: id, data: { endNow: true } })).error, /not running/);
  setClock(7 * MIN + 31000);
  await adminOk('admin.contest.save', { contest: id, data: { endNow: true } });
  c = (await adminOk('admin.contest.get', { contest: id })).contest;
  assert.equal(c.durationMinutes, 8);
  assert.ok(c.endTime - now() <= MIN && c.endTime - now() >= 0);
  setClock(0);
});

test('problems: single saves keep other fields, imports, limits, the answer tester', async () => {
  const id = (await adminOk('admin.contest.save', { data: { title: 'Problem editing', format: 'team', perRound: 3 } })).id;
  await adminOk('admin.problem.save', { contest: id, problem: { round: 1, n: 2, body: 'What is $\\frac{1}{2}+\\frac{1}{2}$?', answers: '1', points: 5, solution: 'Add.' } });
  await adminOk('admin.problem.save', { contest: id, problem: { round: 1, n: 2, answers: '1|one' } });
  let g = await adminOk('admin.contest.get', { contest: id });
  assert.deepEqual([g.problems[1].body, g.problems[1].answers, g.problems[1].points, g.problems[1].solution], ['What is $\\frac{1}{2}+\\frac{1}{2}$?', '1|one', 5, 'Add.']);
  assert.equal(g.problems[0].filled, false);
  assert.equal(g.maxScore, 5);
  assert.match((await admin('admin.problem.save', { contest: id, problem: { round: 2, n: 1, body: 'x' } })).error, /outside this contest/);
  assert.match((await admin('admin.problem.save', { contest: id, problem: { round: 1, n: 4, body: 'x' } })).error, /outside this contest/);
  // figure: stored image, link, pasted SVG, with Asymptote source kept
  await adminOk('admin.problem.save', { contest: id, problem: { round: 1, n: 1, body: 'See figure', image: 'https://example.com/fig.png' } });
  await adminOk('admin.problem.save', { contest: id, problem: { round: 1, n: 3, image: '<?xml version="1.0"?><svg xmlns="http://www.w3.org/2000/svg"/>', imageSource: 'draw(unitcircle);' } });
  g = await adminOk('admin.contest.get', { contest: id });
  assert.deepEqual(g.problems.map((p) => p.imageKind), ['link', '', 'stored']);
  assert.equal(g.problems[0].image, 'https://example.com/fig.png');
  assert.match(g.problems[2].image, /^\/api\/contest\?img=/);
  assert.equal(g.problems[2].imageSource, 'draw(unitcircle);');
  assert.equal(g.problems[2].filled, true);
  await adminOk('admin.problem.save', { contest: id, problem: { round: 1, n: 3, image: '' } });
  assert.equal((await adminOk('admin.contest.get', { contest: id })).problems[2].imageKind, '');
  assert.match((await admin('admin.problem.save', { contest: id, problem: { round: 1, n: 3, image: 'data:image/png;base64,' + 'A'.repeat(1500000) } })).error, /too large/);
  // import (replace)
  const imp = await adminOk('admin.problems.import', { contest: id, replace: true, problems: [{ round: 1, n: 1, body: 'A', answers: '1', points: 2 }, { round: 1, n: 3, body: 'C', answers: '3', points: 4 }] });
  assert.equal(imp.saved, 2);
  g = await adminOk('admin.contest.get', { contest: id });
  assert.deepEqual(g.problems.map((p) => p.body), ['A', '', 'C']);
  assert.match((await admin('admin.problems.import', { contest: id, problems: [{ round: 1, n: 9, body: 'x' }] })).error, /outside/);
  // answer tester uses the real grader
  const yes = await adminOk('admin.grade', { given: '\\dfrac{3}{6}', accepted: '1/2|0.5' });
  assert.equal(yes.correct, false, 'unsimplified fractions are different answers');
  assert.equal((await adminOk('admin.grade', { given: ' $\\frac{1}{2}$ ', accepted: '1/2' })).correct, true);
  assert.equal((await adminOk('admin.grade', { given: '0.50', accepted: '1/2|0.5' })).correct, true);
  assert.equal((await adminOk('admin.grade', { given: 'PI', accepted: '\\pi' })).correct, true);
  assert.equal((await adminOk('admin.grade', { given: '2sqrt(5)', accepted: '2\\sqrt{5}' })).correct, true);
  assert.equal((await adminOk('admin.grade', { given: '', accepted: '' })).correct, false);
});

test('grades: overrides, regrading, reopening a round, removing a participant, reset', async () => {
  await openSignup();
  const u1 = await newUser('gina1', 'Gina');
  const u2 = await newUser('gus1', 'Gus');
  const id = await newContest({ title: 'Grades', format: 'individual', perRound: 3, durationMinutes: 30 }, -MIN);
  await ok('enter', { token: u1.token, contest: id, pledge: true });
  await ok('enter', { token: u2.token, contest: id, pledge: true });
  await ok('submit', { token: u1.token, contest: id, round: 1, answers: ['11', 'twelve', '13'] });
  await ok('submit', { token: u2.token, contest: id, round: 1, answers: ['11', '12', '0'] });
  let sc = await adminOk('admin.scores', { contest: id });
  assert.deepEqual(sc.scores.map((e) => [e.name, e.score, e.rank]), [['Gina', 2, 1], ['Gus', 2, 1]]);
  assert.deepEqual(sc.key.map((k) => k.answers), ['11', '12', '13']);
  const gina = sc.scores.find((e) => e.name === 'Gina');
  assert.deepEqual(gina.rounds[1].correct, [true, false, true]);
  assert.equal(gina.members[0].username, 'gina1');
  // override: accept "twelve"
  await adminOk('admin.override', { contest: id, entry: gina.id, round: 1, index: 1, value: true });
  sc = await adminOk('admin.scores', { contest: id });
  assert.deepEqual(sc.scores.map((e) => [e.name, e.score, e.rank]), [['Gina', 3, 1], ['Gus', 2, 2]]);
  assert.deepEqual(sc.scores[0].rounds[1].manual, [null, true, null]);
  // regrade after changing a key: automatic marks change, the manual one stays
  await adminOk('admin.problem.save', { contest: id, problem: { round: 1, n: 3, answers: '0' } });
  const rg = await adminOk('admin.regrade', { contest: id });
  assert.equal(rg.changed, 2);
  sc = await adminOk('admin.scores', { contest: id });
  assert.deepEqual(sc.scores.map((e) => [e.name, e.score]), [['Gus', 3], ['Gina', 2]]);
  await adminOk('admin.override', { contest: id, entry: gina.id, round: 1, index: 1, value: null });
  sc = await adminOk('admin.scores', { contest: id });
  assert.equal(sc.scores.find((e) => e.name === 'Gina').score, 1);
  assert.equal((await admin('admin.override', { contest: id, entry: gina.id, round: 1, index: 9, value: true })).ok, false);
  assert.equal((await admin('admin.override', { contest: id, entry: 999999, round: 1, index: 0, value: true })).gone, true);
  // who typed what
  await ok('draft', { token: u2.token, contest: id, round: 1, device: 'dev2' });
  // reopen Gina's round: she is back in round 1 and can submit again
  await adminOk('admin.submission.delete', { contest: id, entry: gina.id, round: 1 });
  let s = await ok('state', { token: u1.token, contest: id });
  assert.equal(s.currentRound, 1);
  assert.equal(s.finished, false);
  await ok('draft', { token: u1.token, contest: id, round: 1, device: 'dev1', changes: { 0: { v: '11', t: now() } } });
  const det = await adminOk('admin.entry', { contest: id, entry: gina.id });
  assert.deepEqual(det.drafts.map((d) => [d.n, d.value, d.by, d.device]), [[1, '11', 'Gina', 'dev1']]);
  await ok('submit', { token: u1.token, contest: id, round: 1, answers: ['11', '12', '0'] });
  // remove one participant, then reset the whole contest
  await adminOk('admin.entry.delete', { contest: id, entry: gina.id });
  assert.equal((await api('state', { token: u1.token, contest: id })).needEnter, true);
  assert.equal((await admin('admin.contest.reset', { contest: id })).needConfirm, 'reset');
  await adminOk('admin.contest.reset', { contest: id, confirm: id });
  assert.equal((await adminOk('admin.scores', { contest: id })).scores.length, 0);
});

test('people: teams managed by the organizer', async () => {
  const u = await newUser('p_amy', 'Amy');
  const v = await newUser('p_bob', 'Bob');
  await adminOk('admin.team.create', { name: 'Robots' });
  assert.match((await admin('admin.team.create', { name: 'robots' })).error, /already a team/);
  let people = await adminOk('admin.people');
  const robots = people.teams.find((t) => t.name === 'Robots');
  assert.equal(robots.size, 0);
  await adminOk('admin.user.update', { id: u.id, teamId: robots.id });
  await adminOk('admin.user.update', { id: v.id, team: 'Robots' });
  people = await adminOk('admin.people');
  assert.equal(people.teams.find((t) => t.name === 'Robots').size, 2);
  assert.equal(people.teams.find((t) => t.name === 'Robots').captainId, u.id);
  assert.equal(people.users.find((x) => x.id === v.id).team, 'Robots');
  await adminOk('admin.team.update', { id: robots.id, name: 'Robots 2', captainId: v.id, newCode: true });
  people = await adminOk('admin.people');
  const r2 = people.teams.find((t) => t.id === robots.id);
  assert.equal(r2.name, 'Robots 2');
  assert.equal(r2.captainId, v.id);
  assert.notEqual(r2.code, robots.code);
  await adminOk('admin.user.update', { id: u.id, name: 'Amy Z', username: 'amy_z', email: 'amy@example.com', teamId: null });
  assert.match((await admin('admin.user.update', { id: u.id, username: 'p_bob' })).error, /already taken/);
  assert.equal((await ok('me', { token: u.token })).user.name, 'Amy Z');
  assert.equal((await ok('me', { token: u.token })).team, null);
  // deleting a team with results needs confirmation and removes those results
  const id = await newContest({ title: 'Team results', format: 'team', perRound: 2 }, -MIN);
  await ok('enter', { token: v.token, contest: id, pledge: true });
  const del = await admin('admin.team.delete', { id: robots.id });
  assert.equal(del.needConfirm, 'team');
  await adminOk('admin.team.delete', { id: robots.id, confirm: true });
  assert.equal((await ok('me', { token: v.token })).team, null);
  assert.equal((await adminOk('admin.scores', { contest: id })).scores.length, 0);
});

test('settings: validation, registration code, spreadsheet key', async () => {
  let r = await adminOk('admin.settings.save', { settings: { siteName: '  Jacob\'s Contests  ', maxTeamSize: 999, emailMode: 'weird', retainIntegrityDays: -5, organizerName: 'Jacob', organizerContact: 'jacob@example.com' } });
  assert.equal(r.settings.siteName, "Jacob's Contests");
  assert.equal(r.settings.maxTeamSize, 50);
  assert.equal(r.settings.emailMode, 'off');
  assert.equal(r.settings.retainIntegrityDays, 0);
  assert.match((await admin('admin.settings.save', { settings: { signup: 'code', signupCode: '' } })).error, /registration code/);
  r = await adminOk('admin.settings.save', { settings: { signup: 'code', signupCode: 'owl-2026' } });
  assert.equal(r.settings.signup, 'code');
  const st = await ok('status');
  assert.equal(st.site.siteName, "Jacob's Contests");
  assert.equal(st.site.organizerContact, 'jacob@example.com');
  assert.equal(st.site.exportKey, undefined);
  assert.equal(st.site.signupCode, undefined);
  // email modes
  await adminOk('admin.settings.save', { settings: { signup: 'open', emailMode: 'required', requirePermission: false } });
  assert.match((await api('signup', { username: 'em1', name: 'Em', password: 'secret12', agree: true })).error, /email/);
  assert.match((await api('signup', { username: 'em1', name: 'Em', password: 'secret12', agree: true, email: 'nope' })).error, /email/);
  await ok('signup', { username: 'em1', name: 'Em', password: 'secret12', agree: true, email: 'parent@example.com' });
  await adminOk('admin.settings.save', { settings: { emailMode: 'off' } });
  const u = await ok('signup', { username: 'em2', name: 'Em', password: 'secret12', agree: true, email: 'ignored@example.com' });
  assert.equal(u.user.email, '', 'email is not stored when the organizer switched it off');
  // spreadsheet key
  const id = await newContest({ title: 'Export me', format: 'individual', perRound: 2 }, -MIN);
  const P = (s) => new URLSearchParams(s);
  assert.equal((await exportCsv(P('export=scores&contest=' + id + '&key=anything'), { ip: '5.5.5.5' })).status, 403);
  r = await adminOk('admin.settings.save', { exportKey: 'new' });
  const key = r.settings.exportKey;
  assert.ok(key.length >= 20);
  const csv = await exportCsv(P('export=scores&contest=' + id + '&key=' + key + '&tz=America/New_York'), { ip: '5.5.5.5' });
  assert.equal(csv.status, 200);
  assert.match(csv.text, /^Rank,Name,Username,Team,Score,Out of,/);
  assert.equal((await exportCsv(P('export=nope&contest=' + id + '&key=' + key), { ip: '5.5.5.5' })).status, 404);
  assert.equal((await exportCsv(P('export=scores&contest=missing&key=' + key), { ip: '5.5.5.5' })).status, 400);
  await adminOk('admin.settings.save', { exportKey: 'off' });
  assert.equal((await exportCsv(P('export=scores&contest=' + id + '&key=' + key), { ip: '5.5.5.5' })).status, 403);
});

test('Asymptote figures are compiled through the Asymptote server (here: a stand-in)', async () => {
  let lastBody = '';
  let mode = 'ok';
  const srv = http.createServer((req, res) => {
    const chunks = [];
    req.on('data', (c) => chunks.push(c));
    req.on('end', () => {
      lastBody = Buffer.concat(chunks).toString('utf8');
      if (mode === 'ok' && /f=svg/.test(req.url)) { res.writeHead(200, { 'Content-Type': 'image/svg+xml' }); res.end('<?xml version="1.0"?>\n<svg xmlns="http://www.w3.org/2000/svg" width="20"><path d="M0 0"/></svg>\n'); }
      else { res.writeHead(200, { 'Content-Type': 'text/plain' }); res.end('-: 1.7: no matching variable \'unitcircl\''); }
    });
  });
  await new Promise((r) => srv.listen(0, '127.0.0.1', r));
  process.env.ASYMPTOTE_URL = 'http://127.0.0.1:' + srv.address().port;
  try {
    const out = await adminOk('admin.asy', { code: '[asy]\nsize(100);\ndraw(unitcircle);\n[/asy]', preamble: 'import olympiad;' });
    assert.equal(lastBody, 'import olympiad;\nsize(100);\ndraw(unitcircle);');
    assert.match(out.svg, /<svg/);
    assert.match(out.image, /^data:image\/svg\+xml;base64,/);
    assert.match(Buffer.from(out.image.split(',')[1], 'base64').toString(), /<path d="M0 0"\/>/);
    mode = 'error';
    const bad = await admin('admin.asy', { code: 'draw(unitcircl);' });
    assert.equal(bad.asyError, true);
    assert.match(bad.error, /no matching variable/);
    assert.match((await admin('admin.asy', { code: '   ' })).error, /Paste some/);
  } finally {
    srv.close();
  }
  process.env.ASYMPTOTE_URL = 'http://127.0.0.1:1';
  const down = await admin('admin.asy', { code: 'draw(unitcircle);' });
  assert.equal(down.asyDown, true);
  delete process.env.ASYMPTOTE_URL;
  assert.equal((await api('admin.asy', { code: 'draw(unitcircle);' })).auth, true, 'organizers only');
});

test('the HTTP layer: JSON in, JSON out, friendly errors', async () => {
  const { handleRequest } = await import('../server/http.js');
  const post = (body, headers) => handleRequest(new Request('http://site/api/contest', { method: 'POST', body, headers }));
  let res = await post(JSON.stringify({ action: 'status' }), { 'content-type': 'application/json' });
  assert.equal(res.status, 200);
  assert.equal(res.headers.get('cache-control'), 'no-store');
  const body = await res.json();
  assert.equal(body.ok, true);
  assert.ok(Math.abs(body.serverTime - now()) < 2000);
  assert.equal((await post('not json')).status, 400);
  assert.equal((await post('[1,2]')).status, 400);
  assert.equal((await (await post(JSON.stringify({ action: 'nope' }))).json()).ok, false);
  assert.equal((await (await post(JSON.stringify({ action: 'constructor' }))).json()).ok, false);
  res = await handleRequest(new Request('http://site/api/contest'));
  assert.match(await res.text(), /Contest API is running/);
  assert.equal((await handleRequest(new Request('http://site/api/contest', { method: 'DELETE' }))).status, 405);
  assert.equal((await post('x'.repeat(100), { 'content-length': String(5 * 1024 * 1024) })).status, 413);
});

test('deleting everyone keeps contests and problems', async () => {
  const id = await newContest({ title: 'Survivor', format: 'individual', perRound: 2 }, -MIN);
  const u = await newUser('doomed');
  await ok('enter', { token: u.token, contest: id, pledge: true });
  assert.equal((await admin('admin.deleteAll', { confirm: 'yes' })).needConfirm, 'everyone');
  await adminOk('admin.deleteAll', { confirm: 'DELETE EVERYONE' });
  assert.equal((await api('me', { token: u.token })).auth, true);
  const ov = await adminOk('admin.overview');
  assert.equal(ov.people.users, 0);
  assert.equal(ov.people.teams, 0);
  assert.ok(ov.contests.some((c) => c.id === id));
  assert.equal((await adminOk('admin.contest.get', { contest: id })).problems[0].body.length > 0, true);
});
