import { test, after } from 'node:test';
import assert from 'node:assert/strict';
import { api, ok, admin, adminOk, openSignup, newUser, newContest, cleanup, setClock, q } from './helper.js';

after(cleanup);

test('a brand-new site needs a registration code to sign up', async () => {
  const st = await ok('status');
  assert.equal(st.site.signup, 'code');
  assert.equal(st.site.signupCode, undefined, 'the code itself is never public');
  const bad = await api('signup', { username: 'alice', name: 'Alice A', password: 'secret12', agree: true, permission: true });
  assert.equal(bad.ok, false);
  assert.match(bad.error, /registration code/i);
  const wrong = await api('signup', { username: 'alice', name: 'Alice A', password: 'secret12', agree: true, permission: true, code: 'nope' });
  assert.equal(wrong.ok, false);
  const ov = await adminOk('admin.overview');
  assert.ok(ov.settings.signupCode.length >= 6);
  const good = await ok('signup', { username: 'alice', name: 'Alice A', password: 'secret12', agree: true, permission: true, code: ' ' + ov.settings.signupCode.toLowerCase() + ' ' });
  assert.ok(good.token);
  assert.equal(good.user.name, 'Alice A');
});

test('sign-up validation and unique usernames', async () => {
  await openSignup();
  const base = { name: 'Bob B', password: 'secret12', agree: true };
  assert.match((await api('signup', Object.assign({}, base, { username: 'bo' }))).error, /3–24/);
  assert.match((await api('signup', Object.assign({}, base, { username: 'bob smith' }))).error, /3–24/);
  assert.match((await api('signup', Object.assign({}, base, { username: 'bob', name: '  ' }))).error, /name/i);
  assert.match((await api('signup', Object.assign({}, base, { username: 'bob', password: '12345' }))).error, /at least 6/);
  assert.match((await api('signup', Object.assign({}, base, { username: 'bob', confirm: 'different' }))).error, /do not match/);
  assert.match((await api('signup', Object.assign({}, base, { username: 'bob', agree: false }))).error, /tick the box/);
  await ok('signup', Object.assign({}, base, { username: 'Bob' }));
  const dup = await api('signup', Object.assign({}, base, { username: 'bob' }));
  assert.equal(dup.ok, false);
  assert.match(dup.error, /already taken/);
  // permission box
  await adminOk('admin.settings.save', { settings: { requirePermission: true } });
  assert.match((await api('signup', Object.assign({}, base, { username: 'carol' }))).error, /13 or older/);
  await ok('signup', Object.assign({}, base, { username: 'carol', permission: true }));
  await adminOk('admin.settings.save', { settings: { requirePermission: false } });
});

test('login, wrong passwords, lock-out, and changing the password signs other devices out', async () => {
  const u = await newUser('dave', 'Dave D');
  const l = await ok('login', { username: 'DAVE', password: 'secret12' });
  assert.ok(l.token);
  assert.match((await api('login', { username: 'dave', password: 'wrong' })).error, /password is not right/);
  assert.match((await api('login', { username: 'nobody', password: 'x' })).error, /no account/i);
  const me = await ok('me', { token: u.token });
  assert.equal(me.user.username, 'dave');
  assert.equal(me.team, null);
  // change password
  const bad = await api('profile.update', { token: u.token, password: 'nope', newPassword: 'another12' });
  assert.match(bad.error, /current password/);
  const ch = await ok('profile.update', { token: u.token, password: 'secret12', newPassword: 'another12', name: 'David D' });
  assert.ok(ch.token);
  assert.equal(ch.user.name, 'David D');
  assert.equal((await api('me', { token: u.token })).auth, true, 'old token no longer works');
  assert.equal((await api('me', { token: l.token })).auth, true);
  await ok('me', { token: ch.token });
  await ok('login', { username: 'dave', password: 'another12' });
  // lock-out after many failures
  for (let i = 0; i < 10; i++) await api('login', { username: 'dave', password: 'bad' + i });
  const locked = await api('login', { username: 'dave', password: 'another12' });
  assert.equal(locked.ok, false);
  assert.equal(locked.limited, true);
  setClock(11 * 60 * 1000);
  await ok('login', { username: 'dave', password: 'another12' });
  setClock(0);
});

test('garbage and expired tokens are rejected', async () => {
  for (const token of ['', 'abc', 'a.b', 'eyJ0IjoidSJ9.xxxx', null, 12345]) {
    const r = await api('me', { token });
    assert.equal(r.ok, false);
    assert.equal(r.auth, true);
  }
  const u = await newUser('erin');
  setClock(15 * 24 * 3600 * 1000);
  assert.equal((await api('me', { token: u.token })).auth, true, 'tokens expire after 14 days');
  setClock(0);
  await ok('me', { token: u.token });
});

test('teams: create, join by code, size limit, captain rules, leaving', async () => {
  const a = await newUser('t_ann', 'Ann');
  const b = await newUser('t_ben', 'Ben');
  const c = await newUser('t_cat', 'Cat');
  await adminOk('admin.settings.save', { settings: { maxTeamSize: 2 } });
  await ok('team.create', { token: a.token, name: '  The   Owls ' });
  assert.match((await api('team.create', { token: a.token, name: 'Second' })).error, /already on a team/);
  assert.match((await api('team.create', { token: b.token, name: 'the owls' })).error, /already a team called/);
  let me = await ok('me', { token: a.token });
  assert.equal(me.team.name, 'The Owls');
  assert.equal(me.team.isCaptain, true);
  assert.match(me.team.code, /^[A-Z2-9]{6}$/);
  const code = me.team.code;
  assert.match((await api('team.join', { token: b.token, code: 'ZZZZZZ' })).error, /No team has that code/);
  await ok('team.join', { token: b.token, code: code.toLowerCase().slice(0, 3) + ' ' + code.toLowerCase().slice(3) });
  assert.match((await api('team.join', { token: c.token, code })).error, /full/);
  me = await ok('me', { token: b.token });
  assert.equal(me.team.members.length, 2);
  assert.equal(me.team.isCaptain, false);
  assert.match((await api('team.rename', { token: b.token, name: 'Hawks' })).error, /captain/);
  await ok('team.rename', { token: a.token, name: 'Night Owls' });
  await ok('team.newCode', { token: a.token });
  me = await ok('me', { token: a.token });
  assert.notEqual(me.team.code, code);
  // captain leaves → the other member becomes captain
  await ok('team.leave', { token: a.token });
  me = await ok('me', { token: b.token });
  assert.equal(me.team.isCaptain, true);
  assert.equal(me.team.members.length, 1);
  // kick
  await ok('team.join', { token: c.token, code: me.team.code });
  await ok('team.kick', { token: b.token, userId: c.id });
  assert.equal((await ok('me', { token: c.token })).team, null);
  // last member leaves → team disappears (no contest results)
  await ok('team.leave', { token: b.token });
  assert.equal((await q("SELECT count(*)::int AS n FROM teams WHERE name_key = 'night owls'"))[0].n, 0);
  await adminOk('admin.settings.save', { settings: { maxTeamSize: 4 } });
});

test('team membership is frozen while the team is in a running contest', async () => {
  const a = await newUser('f_ann', 'Ann');
  const b = await newUser('f_ben', 'Ben');
  await ok('team.create', { token: a.token, name: 'Frozen' });
  const code = (await ok('me', { token: a.token })).team.code;
  await ok('team.join', { token: b.token, code });
  const id = await newContest({ title: 'Freeze test', format: 'team', perRound: 3 }, -60000);
  await ok('enter', { token: a.token, contest: id, pledge: true });
  assert.match((await api('team.leave', { token: b.token })).error, /middle of/);
  assert.match((await api('team.kick', { token: a.token, userId: b.id })).error, /middle of/);
  assert.equal((await ok('me', { token: a.token })).team.locked, true);
  setClock(31 * 60 * 1000);
  await ok('team.leave', { token: b.token });
  setClock(0);
});

test('closed sign-up: only organizers create accounts; bulk creation generates usernames and passwords', async () => {
  await adminOk('admin.settings.save', { settings: { signup: 'closed' } });
  assert.match((await api('signup', { username: 'zed', name: 'Zed', password: 'secret12', agree: true })).error, /closed/);
  const r = await adminOk('admin.users.create', {
    users: [
      { name: 'Émile Zola', team: 'Writers' },
      { name: 'Emile Zola', team: 'writers' },
      { name: 'Jo', username: 'jo_custom', password: 'pass1', email: 'jo@example.com' },
    ],
  });
  assert.equal(r.created.length, 3);
  assert.equal(r.created[0].username, 'emile.zola');
  assert.equal(r.created[1].username, 'emile.zola2');
  assert.equal(r.created[2].username, 'jo_custom');
  assert.ok(r.created[0].password.length >= 8);
  const l = await ok('login', { username: 'emile.zola', password: r.created[0].password });
  const me = await ok('me', { token: l.token });
  assert.equal(me.team.name, 'Writers');
  assert.equal(me.team.members.length, 2);
  await ok('login', { username: 'jo_custom', password: 'pass1' });
  const dup = await admin('admin.users.create', { users: [{ name: 'X', username: 'jo_custom' }] });
  assert.match(dup.error, /already taken/);
  // reset password + delete
  const people = await adminOk('admin.people');
  const jo = people.users.find((u) => u.username === 'jo_custom');
  const reset = await adminOk('admin.user.update', { id: jo.id, password: true });
  assert.ok(reset.password);
  assert.equal((await api('login', { username: 'jo_custom', password: 'pass1' })).ok, false);
  await ok('login', { username: 'jo_custom', password: reset.password });
  await adminOk('admin.user.delete', { id: jo.id });
  assert.equal((await api('login', { username: 'jo_custom', password: reset.password })).ok, false);
  await adminOk('admin.settings.save', { settings: { signup: 'open' } });
});

test('admin login: wrong password, rate limit, and token required', async () => {
  assert.equal((await api('admin.overview', {})).auth, true);
  assert.equal((await api('admin.overview', { adminToken: 'x.y' })).auth, true);
  for (let i = 0; i < 8; i++) assert.equal((await api('admin.login', { password: 'bad' }, '9.9.9.9')).ok, false);
  const locked = await api('admin.login', { password: 'admin-pass-123' }, '9.9.9.9');
  assert.equal(locked.limited, true);
  await ok('admin.login', { password: 'admin-pass-123' }, '9.9.9.10');
  // a participant token is not an admin token
  const u = await newUser('mallory');
  assert.equal((await api('admin.overview', { adminToken: u.token })).auth, true);
});
