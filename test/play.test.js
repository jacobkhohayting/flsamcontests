import { test, after } from 'node:test';
import assert from 'node:assert/strict';
import { api, ok, admin, adminOk, openSignup, newUser, newContest, cleanup, setClock, now, q } from './helper.js';

after(cleanup);

const MIN = 60000;
let ann, ben, cat, dan, teamCode;

async function makeTeam(captain, name, members) {
  await ok('team.create', { token: captain.token, name });
  const code = (await ok('me', { token: captain.token })).team.code;
  for (const m of members || []) await ok('team.join', { token: m.token, code });
  return code;
}

test('setup: accounts and a team', async () => {
  await openSignup();
  ann = await newUser('ann', 'Ann A');
  ben = await newUser('ben', 'Ben B');
  cat = await newUser('cat', 'Cat C');
  dan = await newUser('dan', 'Dan D');
  teamCode = await makeTeam(ann, 'Owls', [ben]);
  await makeTeam(cat, 'Hawks', []);
});

test('hidden contests cannot be seen or entered', async () => {
  const id = await newContest({ title: 'Hidden', listed: false }, 10 * MIN);
  const st = await ok('status');
  assert.ok(!st.contests.some((c) => c.id === id));
  assert.equal((await api('enter', { token: ann.token, contest: id, pledge: true })).ok, false);
  assert.equal((await api('state', { token: ann.token, contest: id })).ok, false);
  assert.equal((await api('leaderboard', { contest: id })).ok, false);
});

test('guts round: full flow with passcode, sync, submit, leaderboard', async () => {
  const id = await newContest({ title: 'Guts A', format: 'guts', rounds: 3, perRound: 3, durationMinutes: 30, passcode: 'Pumpkin' }, 5 * MIN);
  const st = await ok('status');
  const pub = st.contests.find((c) => c.id === id);
  assert.equal(pub.state, 'before');
  assert.equal(pub.hasPasscode, true);
  assert.equal(pub.passcode, undefined);
  assert.equal(pub.format, 'guts');
  assert.equal(pub.rounds, 3);

  // entering
  assert.equal((await api('state', { token: ann.token, contest: id })).needEnter, true);
  assert.equal((await api('enter', { token: dan.token, contest: id, pledge: true, passcode: 'pumpkin' })).needTeam, true);
  assert.equal((await api('enter', { token: ann.token, contest: id, pledge: true })).needPasscode, true);
  assert.equal((await api('enter', { token: ann.token, contest: id, pledge: true, passcode: 'wrong' })).needPasscode, true);
  assert.equal((await api('enter', { token: ann.token, contest: id, passcode: 'pumpkin' })).needPledge, true);
  let s = await ok('enter', { token: ann.token, contest: id, pledge: true, passcode: ' PUMPKIN ' });
  assert.equal(s.state, 'before');
  assert.equal(s.problems, undefined, 'no problems before the start');
  assert.equal(s.who.kind, 'team');
  assert.equal(s.who.name, 'Owls');
  assert.deepEqual(s.who.members, ['Ann A', 'Ben B']);
  // the teammate has to enter too (passcode + rules), then shares the entry
  assert.equal((await api('state', { token: ben.token, contest: id })).needEnter, true);
  let me = await ok('me', { token: ben.token });
  assert.equal(me.contests.find((c) => c.id === id).my.teamEntered, true);
  assert.equal(me.contests.find((c) => c.id === id).my.entered, false);
  await ok('enter', { token: ben.token, contest: id, pledge: true, passcode: 'pumpkin' });
  await ok('enter', { token: cat.token, contest: id, pledge: true, passcode: 'pumpkin' });
  assert.equal((await q('SELECT count(*)::int AS n FROM entries WHERE contest_id = $1', [id]))[0].n, 2);

  // nothing can be saved or submitted before the start
  let d = await ok('draft', { token: ann.token, contest: id, round: 1, device: 'devA', changes: { 0: { v: '11', t: now() } } });
  assert.equal(d.answers, undefined);
  assert.match((await api('submit', { token: ann.token, contest: id, round: 1, answers: ['11'] })).error, /not started/);

  setClock(5 * MIN + 1000);
  s = await ok('state', { token: ann.token, contest: id });
  assert.equal(s.state, 'running');
  assert.equal(s.currentRound, 1);
  assert.equal(s.problems.length, 3);
  assert.match(s.problems[0].text, /Problem 1\.1/);
  assert.equal(s.problems[0].answers, undefined, 'answers are never sent');
  assert.equal(s.problems[0].points, 1);
  assert.deepEqual(s.draft.answers, ['', '', '']);

  // live sync between Ann's and Ben's devices
  d = await ok('draft', { token: ann.token, contest: id, round: 1, device: 'devA', changes: { 0: { v: ' 11 ', t: now() - 500 } } });
  assert.deepEqual(d.answers, ['11', '', '']);
  assert.deepEqual(d.devices, ['devA', '', '']);
  d = await ok('draft', { token: ben.token, contest: id, round: 1, device: 'devB', changes: { 1: { v: '12', t: now() - 200 } } });
  assert.deepEqual(d.answers, ['11', '12', '']);
  // an older edit of the same box (typed offline earlier) does not overwrite the newer one
  d = await ok('draft', { token: ben.token, contest: id, round: 1, device: 'devB', changes: { 0: { v: 'old', t: now() - 5000 } } });
  assert.deepEqual(d.answers, ['11', '12', '']);
  // a newer edit does
  d = await ok('draft', { token: ben.token, contest: id, round: 1, device: 'devB', changes: { 0: { v: '99', t: now() } } });
  assert.deepEqual(d.answers, ['99', '12', '']);
  assert.equal(d.devices[0], 'devB');
  // timestamps from the future are clamped to now, so a later honest edit still wins
  await ok('draft', { token: ann.token, contest: id, round: 1, device: 'devA', changes: { 0: { v: 'future', t: now() + 3600000 } } });
  setClock(5 * MIN + 3000);
  d = await ok('draft', { token: ben.token, contest: id, round: 1, device: 'devB', changes: { 0: { v: '11', t: now() } } });
  assert.deepEqual(d.answers, ['11', '12', '']);
  // the other team sees none of it
  d = await ok('draft', { token: cat.token, contest: id, round: 1, device: 'devC' });
  assert.deepEqual(d.answers, ['', '', '']);
  // out-of-range positions and oversized text are ignored / trimmed
  d = await ok('draft', { token: ann.token, contest: id, round: 1, device: 'devA', changes: { 7: 'x', '-1': 'y', 2: 'z'.repeat(500) } });
  assert.equal(d.answers[2].length, 200);
  await ok('draft', { token: ann.token, contest: id, round: 1, device: 'devA', changes: { 2: { v: '', t: now() + 1 } } });

  // submitting
  assert.match((await api('submit', { token: ann.token, contest: id, round: 2, answers: [] })).error, /round 1, not round 2/);
  s = await ok('submit', { token: ann.token, contest: id, round: 1, answers: ['11', ' 12 ', 'wrong'] });
  assert.equal(s.currentRound, 2);
  assert.deepEqual(s.submittedRounds, [1]);
  assert.match(s.problems[0].text, /Problem 2\.1/);
  assert.equal(s.correct, undefined);
  // the teammate's device finds out and cannot submit round 1 again
  d = await ok('draft', { token: ben.token, contest: id, round: 1, device: 'devB' });
  assert.equal(d.stale, true);
  assert.equal(d.currentRound, 2);
  const again = await api('submit', { token: ben.token, contest: id, round: 1, answers: ['0', '0', '0'] });
  assert.equal(again.ok, false);
  assert.equal(again.already, true);

  // live leaderboard: logged-in participants only (default audience), totals only
  let lb = await api('leaderboard', { contest: id });
  assert.equal(lb.ok, false);
  assert.equal(lb.needLogin, true);
  lb = await api('leaderboard', { contest: id, token: dan.token });
  assert.equal(lb.ok, false, 'someone who did not take part cannot see it');
  lb = await ok('leaderboard', { contest: id, token: cat.token });
  assert.equal(lb.live, true);
  assert.deepEqual(lb.rows.map((r) => [r.rank, r.name, r.score, r.rounds, r.you]), [[1, 'Owls', 2, 1, false], [2, 'Hawks', 0, 0, true]]);
  assert.equal(lb.maxScore, 3 * 1 + 3 * 2 + 3 * 3);
  // no results for participants while the contest runs
  assert.equal((await api('results', { contest: id, token: ann.token })).hidden, true);

  // finish all rounds
  await ok('submit', { token: ben.token, contest: id, round: 2, answers: ['21', '22', '23'] });
  s = await ok('submit', { token: ann.token, contest: id, round: 3, answers: ['31', '', '33'] });
  assert.equal(s.finished, true);
  assert.equal(s.problems, undefined);
  assert.equal((await api('submit', { token: ann.token, contest: id, round: 3, answers: [] })).already, true);
  assert.equal((await api('submit', { token: ann.token, contest: id, round: 4, answers: [] })).ok, false);
  lb = await ok('leaderboard', { contest: id, token: ann.token });
  assert.equal(lb.rows[0].score, 2 + 6 + 6);
  setClock(0);
});

test('guts round: time-up — grace period, automatic grading of typed answers, results afterwards', async () => {
  const id = await newContest({ title: 'Guts B', format: 'guts', rounds: 2, perRound: 3, durationMinutes: 10,
    options: { results: { mode: 'auto', audience: 'public', key: true } } }, -MIN);
  await ok('enter', { token: ann.token, contest: id, pledge: true });
  await ok('enter', { token: cat.token, contest: id, pledge: true });
  await ok('submit', { token: ann.token, contest: id, round: 1, answers: ['11', '12', '13'] });
  await ok('draft', { token: ann.token, contest: id, round: 2, device: 'devA', changes: { 0: { v: '21', t: now() }, 2: { v: 'nope', t: now() } } });
  // Hawks typed in round 1 but never submitted
  await ok('draft', { token: cat.token, contest: id, round: 1, device: 'devC', changes: { 1: { v: '12', t: now() } } });

  // 10 s after the end: still accepted (grace period)
  setClock(9 * MIN + 10000);
  let d = await ok('draft', { token: ann.token, contest: id, round: 2, device: 'devA', changes: { 1: { v: '22', t: now() } } });
  assert.equal(d.state, 'ended');
  assert.deepEqual(d.answers, ['21', '22', 'nope']);
  let lb = await ok('leaderboard', { contest: id });
  assert.equal(lb.live, true, 'during the grace period the live board is still up');
  // after the grace period: closed
  setClock(9 * MIN + 30000);
  d = await ok('draft', { token: ann.token, contest: id, round: 2, device: 'devA', changes: { 1: { v: 'late', t: now() } } });
  assert.equal(d.answers, undefined);
  const late = await api('submit', { token: ann.token, contest: id, round: 2, answers: ['21', '22', '23'] });
  assert.equal(late.ok, false);
  assert.equal(late.closed, true);
  // the first look at the contest afterwards grades the unsubmitted answers
  const s = await ok('state', { token: ann.token, contest: id });
  assert.equal(s.state, 'ended');
  assert.deepEqual(s.submittedRounds, [1, 2]);
  assert.equal(s.problems, undefined);
  lb = await ok('leaderboard', { contest: id });
  assert.equal(lb.final, true);
  assert.equal(lb.live, false);
  assert.deepEqual(lb.rows.map((r) => [r.rank, r.name, r.score]), [[1, 'Owls', 3 + 4], [2, 'Hawks', 1]]);
  const subs = await q('SELECT s.round, s.final, s.submitted_by, s.answers FROM submissions s JOIN entries e ON e.id = s.entry_id WHERE e.contest_id = $1 ORDER BY e.id, s.round', [id]);
  assert.deepEqual(subs.map((x) => [x.round, x.final, x.submitted_by == null]), [[1, false, false], [2, true, true], [1, true, true]]);
  assert.deepEqual(subs[1].answers, ['21', '22', 'nope']);
  // own results with the key
  const r = await ok('results', { contest: id, token: ann.token });
  assert.equal(r.score, 7);
  assert.equal(r.rank, 1);
  assert.equal(r.rounds.length, 2);
  assert.deepEqual(r.rounds[1].problems.map((x) => [x.yours, x.correct, x.accepted]), [['21', true, '21'], ['22', true, '22'], ['nope', false, '23']]);
  const rc = await ok('results', { contest: id, token: cat.token });
  assert.equal(rc.rounds.length, 2, 'with the key published, unreached rounds are shown too');
  assert.equal(rc.rounds[1].submitted, false);
  assert.equal((await api('results', { contest: id, token: dan.token })).hidden, true);
  setClock(0);
});

test('extending a finished contest takes the automatic submissions back', async () => {
  const id = await newContest({ title: 'Guts C', format: 'guts', rounds: 2, perRound: 2, durationMinutes: 10 }, -MIN);
  await ok('enter', { token: ann.token, contest: id, pledge: true });
  await ok('draft', { token: ann.token, contest: id, round: 1, device: 'devA', changes: { 0: { v: '11', t: now() } } });
  setClock(10 * MIN);
  let s = await ok('state', { token: ann.token, contest: id });
  assert.deepEqual(s.submittedRounds, [1]);
  const saved = await adminOk('admin.contest.save', { contest: id, data: { durationMinutes: 30 } });
  assert.equal(saved.reopened, 1);
  s = await ok('state', { token: ann.token, contest: id });
  assert.equal(s.state, 'running');
  assert.deepEqual(s.submittedRounds, []);
  assert.deepEqual(s.draft.answers, ['11', ''], 'what was typed is still there');
  setClock(0);
});

test('team round: one page of questions, shared answers, no live leaderboard, results when published', async () => {
  const id = await newContest({ title: 'Team A', format: 'team', perRound: 5, durationMinutes: 20, rounds: 9 }, -MIN);
  let st = (await ok('status')).contests.find((c) => c.id === id);
  assert.equal(st.rounds, 1, 'team rounds always have a single round');
  assert.equal(st.perRound, 5);
  assert.equal(st.liveLeaderboard, false);
  assert.equal(st.teamBased, true);
  assert.equal((await api('enter', { token: dan.token, contest: id, pledge: true })).needTeam, true);
  let s = await ok('enter', { token: ann.token, contest: id, pledge: true });
  assert.equal(s.problems.length, 5);
  await ok('enter', { token: ben.token, contest: id, pledge: true });
  await ok('enter', { token: cat.token, contest: id, pledge: true });
  await ok('draft', { token: ann.token, contest: id, round: 1, device: 'devA', changes: { 0: { v: '11', t: now() }, 4: { v: '15', t: now() } } });
  const d = await ok('draft', { token: ben.token, contest: id, round: 1, device: 'devB', changes: { 1: { v: '12', t: now() } } });
  assert.deepEqual(d.answers, ['11', '12', '', '', '15']);
  // no leaderboard during the round, not even for participants
  let lb = await api('leaderboard', { contest: id, token: ann.token });
  assert.equal(lb.hidden, true);
  assert.match(lb.error, /no live leaderboard/);
  // Ben submits for the team; Ann's device finds out
  s = await ok('submit', { token: ben.token, contest: id, round: 1, answers: ['11', '12', '', '', '15'] });
  assert.equal(s.finished, true);
  assert.equal((await ok('draft', { token: ann.token, contest: id, round: 1, device: 'devA' })).stale, true);
  await ok('submit', { token: cat.token, contest: id, round: 1, answers: ['11', '12', '13', '14', '15'] });
  // after the end: results stay hidden until published (default for team rounds)
  setClock(25 * MIN);
  lb = await api('leaderboard', { contest: id, token: ann.token });
  assert.equal(lb.hidden, true);
  assert.match(lb.error, /not been published/);
  assert.match((await api('results', { contest: id, token: ann.token })).error, /not been published/);
  assert.equal((await ok('me', { token: ann.token })).contests.find((c) => c.id === id).my.resultsOwn, false);
  await adminOk('admin.publish', { contest: id, published: true });
  lb = await ok('leaderboard', { contest: id, token: ann.token });
  assert.deepEqual(lb.rows.map((r) => [r.rank, r.name, r.score]), [[1, 'Hawks', 5], [2, 'Owls', 3]]);
  const r = await ok('results', { contest: id, token: ann.token });
  assert.equal(r.rank, 2);
  assert.equal(r.key, false);
  assert.equal(r.rounds[0].problems[0].accepted, undefined);
  assert.deepEqual(r.rounds[0].problems.map((x) => x.correct), [true, true, false, false, true]);
  assert.equal((await ok('me', { token: ann.token })).contests.find((c) => c.id === id).my.resultsOwn, true);
  await adminOk('admin.publish', { contest: id, published: false });
  assert.equal((await api('leaderboard', { contest: id, token: ann.token })).hidden, true);
  setClock(0);
});

test('individual round: everyone on their own, teammates see nothing of each other', async () => {
  const id = await newContest({ title: 'Indiv A', format: 'individual', perRound: 4, durationMinutes: 20,
    options: { results: { mode: 'auto', ranking: true, own: true } } }, -MIN);
  let s = await ok('enter', { token: ann.token, contest: id, pledge: true });
  assert.equal(s.who.kind, 'user');
  assert.equal(s.who.name, 'Ann A');
  assert.equal(s.problems.length, 4);
  await ok('enter', { token: ben.token, contest: id, pledge: true });
  await ok('enter', { token: dan.token, contest: id, pledge: true });    // no team needed
  assert.equal((await q('SELECT count(*)::int AS n FROM entries WHERE contest_id = $1 AND user_id IS NOT NULL', [id]))[0].n, 3);
  await ok('draft', { token: ann.token, contest: id, round: 1, device: 'devA', changes: { 0: { v: '11', t: now() } } });
  // the teammate (same team "Owls") does NOT see Ann's answers
  let d = await ok('draft', { token: ben.token, contest: id, round: 1, device: 'devB' });
  assert.deepEqual(d.answers, ['', '', '', '']);
  // Ann's own second device does
  d = await ok('draft', { token: ann.token, contest: id, round: 1, device: 'devA2' });
  assert.deepEqual(d.answers, ['11', '', '', '']);
  await ok('submit', { token: ann.token, contest: id, round: 1, answers: ['11', '12', '13', 'x'] });
  // Ben is unaffected by Ann's submission
  d = await ok('draft', { token: ben.token, contest: id, round: 1, device: 'devB', changes: { 0: { v: '11', t: now() } } });
  assert.equal(d.stale, false);
  await ok('submit', { token: ben.token, contest: id, round: 1, answers: ['11', '', '', ''] });
  assert.equal((await api('leaderboard', { contest: id, token: ann.token })).hidden, true);
  setClock(25 * MIN);
  const lb = await ok('leaderboard', { contest: id, token: dan.token });
  assert.deepEqual(lb.rows.map((r) => [r.rank, r.name, r.score, r.you]), [[1, 'Ann A', 3, false], [2, 'Ben B', 1, false], [3, 'Dan D', 0, true]]);
  setClock(0);
});

test('results settings: never / ranking only / own answers only', async () => {
  const mk = async (results) => {
    const id = await newContest({ title: 'R ' + JSON.stringify(results), format: 'individual', perRound: 2, durationMinutes: 5, options: { results } }, -MIN);
    await ok('enter', { token: ann.token, contest: id, pledge: true });
    await ok('submit', { token: ann.token, contest: id, round: 1, answers: ['11', '0'] });
    return id;
  };
  const never = await mk({ mode: 'never' });
  const rankOnly = await mk({ mode: 'auto', ranking: true, own: false });
  const ownOnly = await mk({ mode: 'auto', ranking: false, own: true });
  setClock(10 * MIN);
  assert.equal((await api('leaderboard', { contest: never, token: ann.token })).hidden, true);
  assert.equal((await api('results', { contest: never, token: ann.token })).hidden, true);
  await adminOk('admin.publish', { contest: never, published: true });
  assert.equal((await api('leaderboard', { contest: never, token: ann.token })).hidden, true, '"never" wins over publishing');
  assert.equal((await api('leaderboard', { contest: rankOnly, token: ann.token })).ok, true);
  assert.equal((await api('results', { contest: rankOnly, token: ann.token })).hidden, true);
  assert.equal((await api('leaderboard', { contest: ownOnly, token: ann.token })).hidden, true);
  const r = await ok('results', { contest: ownOnly, token: ann.token });
  assert.equal(r.rank, null, 'no rank when the ranking is not shown');
  assert.equal(r.score, 1);
  setClock(0);
});

test('figures are only reachable through signed links for released problems', async () => {
  const id = await newContest({ title: 'Figures', format: 'team', perRound: 2, durationMinutes: 20 }, 5 * MIN);
  const png = 'data:image/png;base64,iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mNkYPhfDwAChwGA60e6kgAAAABJRU5ErkJggg==';
  await adminOk('admin.problem.save', { contest: id, problem: { round: 1, n: 1, image: png } });
  await adminOk('admin.problem.save', { contest: id, problem: { round: 1, n: 2, image: '<svg xmlns="http://www.w3.org/2000/svg" width="10" height="10"><script>alert(1)</script><circle r="4"/></svg>' } });
  assert.match((await admin('admin.problem.save', { contest: id, problem: { round: 1, n: 1, image: 'javascript:alert(1)' } })).error, /https/);
  assert.match((await admin('admin.problem.save', { contest: id, problem: { round: 1, n: 1, image: 'data:text/html;base64,PGI+' } })).error, /PNG, JPEG/);
  assert.match((await admin('admin.problem.save', { contest: id, problem: { round: 1, n: 1, image: 'http://example.com/a.png' } })).error, /https/);
  await ok('enter', { token: ann.token, contest: id, pledge: true });
  setClock(6 * MIN);
  const s = await ok('state', { token: ann.token, contest: id });
  assert.match(s.problems[0].image, /^\/api\/contest\?img=/);
  const { handleRequest } = await import('../server/http.js');
  const res = await handleRequest(new Request('http://x' + s.problems[0].image));
  assert.equal(res.status, 200);
  assert.equal(res.headers.get('content-type'), 'image/png');
  assert.equal((await res.arrayBuffer()).byteLength, 70);
  const svg = await handleRequest(new Request('http://x' + s.problems[1].image));
  assert.equal(svg.headers.get('content-type'), 'image/svg+xml');
  assert.match(svg.headers.get('content-security-policy'), /sandbox/);
  // the same link is handed out every time (so browsers can cache it)
  assert.equal((await ok('state', { token: ann.token, contest: id })).problems[0].image, s.problems[0].image);
  // tampering
  const bad = await handleRequest(new Request('http://x/api/contest?img=' + encodeURIComponent(decodeURIComponent(s.problems[0].image.split('=')[1]).replace(/.$/, 'A'))));
  assert.equal(bad.status, 404);
  assert.equal((await handleRequest(new Request('http://x/api/contest?img=nonsense'))).status, 404);
  // a user token cannot be used as an image token
  assert.equal((await handleRequest(new Request('http://x/api/contest?img=' + encodeURIComponent(ann.token)))).status, 404);
  setClock(0);
});

test('shuffled order (team / individual): stable per participant, different between participants', async () => {
  const id = await newContest({ title: 'Shuffle', format: 'individual', perRound: 12, durationMinutes: 20, options: { integrity: { shuffle: true } } }, -MIN);
  const a1 = await ok('enter', { token: ann.token, contest: id, pledge: true });
  const b1 = await ok('enter', { token: ben.token, contest: id, pledge: true });
  const a2 = await ok('state', { token: ann.token, contest: id });
  assert.deepEqual(a1.order, a2.order);
  assert.deepEqual(a1.order.slice().sort((x, y) => x - y), [0, 1, 2, 3, 4, 5, 6, 7, 8, 9, 10, 11]);
  assert.notDeepEqual(a1.order, b1.order);
  assert.deepEqual(a1.problems.map((p) => p.n), [1, 2, 3, 4, 5, 6, 7, 8, 9, 10, 11, 12], 'problems themselves stay in true order');
  const guts = await newContest({ title: 'No shuffle in guts', format: 'guts', options: { integrity: { shuffle: true } } }, -MIN);
  assert.equal((await ok('enter', { token: ann.token, contest: guts, pledge: true })).order, null);
});

test('a contest that was never scheduled, and one that already ended', async () => {
  const uns = await newContest({ title: 'Unscheduled', format: 'individual', perRound: 2 });
  let s = await ok('enter', { token: ann.token, contest: uns, pledge: true });
  assert.equal(s.state, 'unscheduled');
  assert.equal(s.problems, undefined);
  assert.match((await api('submit', { token: ann.token, contest: uns, round: 1, answers: [] })).error, /not started/);
  const over = await newContest({ title: 'Over', format: 'individual', perRound: 2, durationMinutes: 5 }, -10 * MIN);
  assert.match((await api('enter', { token: ann.token, contest: over, pledge: true })).error, /has ended/);
});

test('simultaneous submissions of the same round: exactly one wins', async () => {
  const id = await newContest({ title: 'Race', format: 'guts', rounds: 2, perRound: 2, durationMinutes: 20 }, -MIN);
  await ok('enter', { token: ann.token, contest: id, pledge: true });
  await ok('enter', { token: ben.token, contest: id, pledge: true });
  const results = await Promise.all([
    api('submit', { token: ann.token, contest: id, round: 1, answers: ['11', '12'] }),
    api('submit', { token: ben.token, contest: id, round: 1, answers: ['0', '0'] }),
    api('submit', { token: ann.token, contest: id, round: 1, answers: ['11', '12'] }),
  ]);
  assert.equal(results.filter((r) => r.ok).length, 1);
  assert.equal(results.filter((r) => !r.ok && r.already).length, 2);
  assert.equal((await q('SELECT count(*)::int AS n FROM submissions s JOIN entries e ON e.id = s.entry_id WHERE e.contest_id = $1', [id]))[0].n, 1);
  // simultaneous first entry of two teammates creates one entry
  const id2 = await newContest({ title: 'Race 2', format: 'team', perRound: 2 }, -MIN);
  const both = await Promise.all([
    api('enter', { token: ann.token, contest: id2, pledge: true }),
    api('enter', { token: ben.token, contest: id2, pledge: true }),
  ]);
  assert.ok(both.every((r) => r.ok));
  assert.equal((await q('SELECT count(*)::int AS n FROM entries WHERE contest_id = $1', [id2]))[0].n, 1);
  assert.equal((await q('SELECT count(*)::int AS n FROM entry_members m JOIN entries e ON e.id = m.entry_id WHERE e.contest_id = $1', [id2]))[0].n, 2);
});

test('someone who leaves a team keeps access to results but not to the team\'s live contest', async () => {
  const id = await newContest({ title: 'Leaver', format: 'team', perRound: 2, durationMinutes: 5, options: { results: { mode: 'auto' } } }, -MIN);
  const eve = await newUser('eve', 'Eve E');
  await ok('team.join', { token: eve.token, code: teamCode });
  await ok('enter', { token: eve.token, contest: id, pledge: true });
  await ok('submit', { token: eve.token, contest: id, round: 1, answers: ['11', '12'] });
  setClock(60 * MIN);                    // every contest the team entered in this file is over by now
  await ok('team.leave', { token: eve.token });
  assert.equal((await api('state', { token: eve.token, contest: id })).needTeam, true);
  const r = await ok('results', { contest: id, token: eve.token });
  assert.equal(r.score, 2);
  assert.equal((await ok('leaderboard', { contest: id, token: eve.token })).rows[0].you, true);
  setClock(0);
});
