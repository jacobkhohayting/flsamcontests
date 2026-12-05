// Whatever a page (or a stranger with curl) sends, the server must answer with a clear message — never crash
// with the catch-all "Something went wrong".
import { test, after } from 'node:test';
import assert from 'node:assert/strict';
import { api, ok, admin, adminOk, openSignup, newUser, newContest, cleanup, now, q } from './helper.js';
import { ACTIONS } from '../server/core.js';

after(cleanup);

const WEIRD = [undefined, null, '', ' ', 0, -1, 1.5, 1e21, NaN, true, false, [], {}, [1, 2], { a: 1 }, 'x'.repeat(5000), '💥', '\u0000', "'; DROP TABLE users; --", '<script>alert(1)</script>', '../../etc/passwd', '__proto__', 'constructor'];
const FIELDS = ['contest', 'round', 'answers', 'changes', 'events', 'device', 'info', 'passcode', 'pledge', 'username', 'password', 'name', 'email', 'code',
  'entry', 'index', 'value', 'id', 'teamId', 'team', 'userId', 'data', 'problem', 'problems', 'settings', 'users', 'tables', 'tz', 'given', 'accepted', 'confirm', 'published', 'newPassword', 'exportKey', 'people'];

test('odd input never produces an internal error', async () => {
  await openSignup();
  const u = await newUser('fuzz', 'Fuzz');
  await ok('team.create', { token: u.token, name: 'Fuzzers' });
  const guts = await newContest({ title: 'Fuzz guts', format: 'guts', rounds: 2, perRound: 2 }, -60000);
  const ind = await newContest({ title: 'Fuzz ind', format: 'individual', perRound: 2 }, -60000);
  await ok('enter', { token: u.token, contest: guts, pledge: true });
  await ok('enter', { token: u.token, contest: ind, pledge: true });
  const adminToken = (await ok('admin.login', { password: 'admin-pass-123' })).adminToken;
  const bad = [];
  let calls = 0;
  for (const action of Object.keys(ACTIONS)) {
    if (action === 'admin.deleteAll' || action === 'admin.asy' || action === 'admin.login') continue;
    for (const field of FIELDS) {
      for (const value of WEIRD) {
        for (const contest of [guts, ind]) {
          const payload = { action, token: u.token, adminToken, contest, round: 1 };
          payload[field] = value;
          const r = await api(action, payload);
          calls++;
          if (!r || typeof r !== 'object') bad.push([action, field, String(value).slice(0, 20), 'no object']);
          else if (!r.ok && (r.badValue || /Something went wrong/.test(r.error || ''))) bad.push([action, field, JSON.stringify(value === undefined ? 'undefined' : value).slice(0, 30)]);
          if (field !== 'contest') break;      // the second contest only matters when "contest" itself is not the fuzzed field... keep runs short
        }
      }
    }
  }
  assert.deepEqual(bad.slice(0, 15), [], bad.length + ' internal errors out of ' + calls + ' calls');
  assert.ok(calls > 15000);
});

test('fractional and absurd timestamps in answers are handled', async () => {
  const u = await newUser('fuzz2', 'Fuzz Two');
  const id = await newContest({ title: 'Stamps', format: 'individual', perRound: 3 }, -60000);
  await ok('enter', { token: u.token, contest: id, pledge: true });
  let d = await ok('draft', { token: u.token, contest: id, round: 1, device: 'd', changes: { 0: { v: 'a', t: now() - 100.5 }, 1: { v: 'b', t: -5 }, 2: { v: 'c', t: 'yesterday' } } });
  assert.deepEqual(d.answers, ['a', 'b', 'c']);
  d = await ok('draft', { token: u.token, contest: id, round: 1, device: 'd', changes: { 0: { v: 'a2', t: 9e15 }, 1: { v: { nested: true }, t: now() }, 2: [1, 2, 3] } });
  assert.equal(d.answers[0], 'a2');
  const stamps = await q('SELECT stamp FROM drafts');
  stamps.forEach((r) => assert.ok(Number.isInteger(r.stamp) && r.stamp <= now() + 1000));
});
