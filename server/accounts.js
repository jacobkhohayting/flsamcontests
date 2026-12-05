// Accounts and teams.
//
// Every participant has an account (username + password + their name). A person can be on one team at a time;
// a team is created by one person and the others join it with the team's code. Team and guts rounds are played
// by the team, individual rounds by each person alone.

import { randomBytes } from 'node:crypto';
import { q, tx } from './db.js';
import { ready } from './schema.js';
import { getSettings } from './settings.js';
import {
  hashPassword, verifyPassword, makeToken, readToken, USER_TOKEN_MS,
  assertNotLimited, recordFailure, clearFailures, hashedIp, sameSecret,
} from './auth.js';
import { now, str, cleanName, nameKey, fail, authFail, randomCode } from './util.js';

export const USERNAME_RE = /^[a-z0-9][a-z0-9._-]{2,23}$/i;
export const EMAIL_RE = /^[^\s@]+@[^\s@]+\.[^\s@]+$/;
export const MIN_PASSWORD = 6;
export const MAX_PASSWORD = 72;
const WINDOW_MS = 10 * 60 * 1000;

export function checkUsername(v) {
  const u = str(v, 60);
  if (!u) throw fail('Please choose a username.');
  if (!USERNAME_RE.test(u)) throw fail('Usernames are 3–24 characters: letters, numbers, dots, dashes or underscores (no spaces).');
  return u;
}

export function checkName(v) {
  const n = cleanName(v, 60);
  if (!n) throw fail('Please enter your name.');
  return n;
}

export function checkPassword(v, min) {
  const p = v == null ? '' : String(v);
  if (p.length < (min || MIN_PASSWORD)) throw fail('Please choose a password of at least ' + (min || MIN_PASSWORD) + ' characters.');
  if (p.length > MAX_PASSWORD) throw fail('That password is too long (' + MAX_PASSWORD + ' characters max).');
  return p;
}

export function checkEmail(v, mode) {
  const e = str(v, 120);
  if (mode === 'off') return '';
  if (!e) {
    if (mode === 'required') throw fail('Please enter an email address.');
    return '';
  }
  if (!EMAIL_RE.test(e)) throw fail('That email address does not look right.');
  return e;
}

const userToken = (u) => makeToken({ t: 'u', u: u.id, v: u.token_version }, USER_TOKEN_MS);

function publicUser(u) {
  return { id: u.id, username: u.username, name: u.name, email: u.email || '', teamId: u.team_id || null };
}

// ---------- who is calling? ----------
/** The logged-in user of a request, or an error that sends the page back to the login form. */
export async function requireUser(p) {
  const payload = await readToken(p && p.token, 'u');
  if (!payload) throw authFail('Please log in.');
  await ready();
  const rows = await q('SELECT * FROM users WHERE id = $1', [payload.u]);
  const u = rows[0];
  if (!u || u.token_version !== payload.v) throw authFail('Please log in again.');
  return u;
}

/** Same, but returns null instead of failing (pages that work with or without a login). */
export async function optionalUser(p) {
  if (!p || !p.token) return null;
  try { return await requireUser(p); } catch (err) { if (err && err.flags && err.flags.auth) return null; throw err; }
}

// ---------- sign up / log in ----------
export async function signup(p, ctx) {
  const settings = await getSettings();
  if (settings.signup === 'closed') {
    throw fail('Sign-up is closed. The organizers create the accounts for this site — ask them for your username and password.');
  }
  const ipKey = 'signup:' + (await hashedIp(ctx.ip));
  // Generous on purpose: a whole class signing up from one school network shares one address.
  await assertNotLimited(ipKey, 150, 'Too many sign-up attempts from this network.');
  if (settings.signup === 'code') {
    const given = str(p.code, 80).toLowerCase().replace(/\s+/g, '');
    const want = settings.signupCode.toLowerCase().replace(/\s+/g, '');
    if (!given || !sameSecret(given, want)) {
      await recordFailure(ipKey, WINDOW_MS);
      throw fail(given ? 'That registration code is not right. Ask the organizers for the code.' : 'Please enter the registration code the organizers gave you.');
    }
  }
  const username = checkUsername(p.username);
  const name = checkName(p.name);
  const password = checkPassword(p.password);
  if (p.confirm != null && String(p.confirm) !== password) throw fail('The two passwords do not match.');
  const email = checkEmail(p.email, settings.emailMode);
  if (p.agree !== true) throw fail('Please tick the box to confirm you have read what this site records.');
  if (settings.requirePermission && p.permission !== true) {
    throw fail('Please confirm that you are 13 or older, or that a parent or guardian has given permission.');
  }
  const hash = await hashPassword(password);
  const t = now();
  const rows = await q(
    `INSERT INTO users (username, username_key, name, email, pass_hash, created_at, created_by, consent_at, last_seen)
     VALUES ($1, $2, $3, $4, $5, $6, 'self', $6, $6)
     ON CONFLICT (username_key) DO NOTHING RETURNING *`,
    [username, username.toLowerCase(), name, email, hash, t]);
  if (!rows.length) throw fail('The username "' + username + '" is already taken. Choose another one, or log in if it is yours.');
  await recordFailure(ipKey, WINDOW_MS);   // counts successful sign-ups too, so one network cannot create accounts endlessly
  return { ok: true, token: await userToken(rows[0]), user: publicUser(rows[0]) };
}

export async function login(p, ctx) {
  const username = str(p.username, 60);
  const password = p.password == null ? '' : String(p.password);
  if (!username) throw fail('Please enter your username.');
  if (!password) throw fail('Please enter your password.');
  const key = 'login:' + username.toLowerCase();
  const ipKey = 'loginip:' + (await hashedIp(ctx.ip));
  await assertNotLimited(key, 10, 'Too many wrong passwords for this account.');
  await assertNotLimited(ipKey, 40, 'Too many failed logins from this network.');
  await ready();
  const rows = await q('SELECT * FROM users WHERE username_key = $1', [username.toLowerCase()]);
  const u = rows[0];
  const ok = u ? await verifyPassword(password, u.pass_hash) : false;
  if (!ok) {
    await recordFailure(key, WINDOW_MS);
    await recordFailure(ipKey, WINDOW_MS);
    throw fail(u ? 'That password is not right.' : 'There is no account with that username. Check the spelling, or sign up first.');
  }
  await clearFailures(key);
  await q('UPDATE users SET last_seen = $1 WHERE id = $2', [now(), u.id]);
  return { ok: true, token: await userToken(u), user: publicUser(u) };
}

export async function updateProfile(p) {
  const u = await requireUser(p);
  const settings = await getSettings();
  const sets = [];
  const vals = [];
  const add = (col, v) => { vals.push(v); sets.push(col + ' = $' + vals.length); };
  if (p.name !== undefined) add('name', checkName(p.name));
  if (p.email !== undefined && settings.emailMode !== 'off') add('email', checkEmail(p.email, settings.emailMode));
  let bump = false;
  if (p.newPassword !== undefined && p.newPassword !== '') {
    if (!(await verifyPassword(p.password == null ? '' : String(p.password), u.pass_hash))) throw fail('Your current password is not right.');
    add('pass_hash', await hashPassword(checkPassword(p.newPassword)));
    bump = true;
  }
  if (!sets.length) return { ok: true, user: publicUser(u) };
  if (bump) sets.push('token_version = token_version + 1');     // signs out every other device
  vals.push(u.id);
  const rows = await q('UPDATE users SET ' + sets.join(', ') + ' WHERE id = $' + vals.length + ' RETURNING *', vals);
  const out = { ok: true, user: publicUser(rows[0]) };
  if (bump) out.token = await userToken(rows[0]);
  return out;
}

// ---------- teams ----------
export function checkTeamName(v) {
  const n = cleanName(v, 40);
  if (!n) throw fail('Please enter a team name.');
  return n;
}

export async function newTeamCode(run) {
  for (let i = 0; i < 20; i++) {
    const code = randomCode(6, randomBytes);
    const rows = await run('SELECT 1 FROM teams WHERE code = $1', [code]);
    if (!rows.length) return code;
  }
  throw new Error('Could not generate a team code.');
}

/** True while this team is taking part in a contest that is running right now (membership is frozen meanwhile). */
export async function teamInRunningContest(teamId, run) {
  const t = now();
  const rows = await (run || q)(
    `SELECT c.title FROM entries e JOIN contests c ON c.id = e.contest_id
      WHERE e.team_id = $1 AND c.start_time IS NOT NULL AND c.start_time <= $2
        AND c.start_time + c.duration_min::bigint * 60000 > $2 LIMIT 1`, [teamId, t]);
  return rows.length ? rows[0].title : null;
}

export async function teamView(teamId, viewerId) {
  if (!teamId) return null;
  const rows = await q('SELECT * FROM teams WHERE id = $1', [teamId]);
  if (!rows.length) return null;
  const team = rows[0];
  const members = await q('SELECT id, name, username FROM users WHERE team_id = $1 ORDER BY name, id', [teamId]);
  return {
    id: team.id,
    name: team.name,
    code: team.code,
    captainId: team.captain_id,
    isCaptain: team.captain_id === viewerId,
    members: members.map((m) => ({ id: m.id, name: m.name, username: m.username, captain: m.id === team.captain_id, you: m.id === viewerId })),
    locked: !!(await teamInRunningContest(teamId)),
  };
}

export async function createTeam(p) {
  const u = await requireUser(p);
  if (u.team_id) throw fail('You are already on a team. Leave it first if you want to start a new one.');
  const name = checkTeamName(p.name);
  await tx(async (run) => {
    const code = await newTeamCode(run);
    const rows = await run(
      `INSERT INTO teams (name, name_key, code, captain_id, created_at) VALUES ($1, $2, $3, $4, $5)
       ON CONFLICT (name_key) DO NOTHING RETURNING id`, [name, nameKey(name), code, u.id, now()]);
    if (!rows.length) throw fail('There is already a team called "' + name + '". If it is your team, ask a teammate for the team code and join it instead.');
    const upd = await run('UPDATE users SET team_id = $1 WHERE id = $2 AND team_id IS NULL RETURNING id', [rows[0].id, u.id]);
    if (!upd.length) throw fail('You are already on a team.');
  });
  return { ok: true };
}

export async function joinTeam(p, ctx) {
  const u = await requireUser(p);
  if (u.team_id) throw fail('You are already on a team. Leave it first if you want to join another one.');
  const code = str(p.code, 40).toUpperCase().replace(/[^A-Z0-9]/g, '');
  if (!code) throw fail('Please enter the team code a teammate gave you.');
  const key = 'join:' + u.id;
  await assertNotLimited(key, 15, 'Too many wrong team codes.');
  const settings = await getSettings();
  await tx(async (run) => {
    const rows = await run('SELECT * FROM teams WHERE code = $1 FOR UPDATE', [code]);
    if (!rows.length) {
      throw fail('No team has that code. Check it with your teammate (codes look like K7M4QX).', { badCode: true });
    }
    const team = rows[0];
    const count = await run('SELECT count(*)::int AS n FROM users WHERE team_id = $1', [team.id]);
    if (settings.maxTeamSize > 0 && count[0].n >= settings.maxTeamSize) {
      throw fail('Team "' + team.name + '" is full (' + settings.maxTeamSize + ' people max).');
    }
    const upd = await run('UPDATE users SET team_id = $1 WHERE id = $2 AND team_id IS NULL RETURNING id', [team.id, u.id]);
    if (!upd.length) throw fail('You are already on a team.');
    if (!team.captain_id) await run('UPDATE teams SET captain_id = $1 WHERE id = $2', [u.id, team.id]);
  }).catch(async (err) => {
    if (err && err.flags && err.flags.badCode) await recordFailure(key, WINDOW_MS);
    throw err;
  });
  return { ok: true };
}

/** Removes a person from their team. Used by "leave", by a captain removing someone, and by the organizers. */
export async function removeFromTeam(userId, run) {
  const rows = await run('SELECT team_id FROM users WHERE id = $1 FOR UPDATE', [userId]);
  if (!rows.length || !rows[0].team_id) return null;
  const teamId = rows[0].team_id;
  await run('UPDATE users SET team_id = NULL WHERE id = $1', [userId]);
  const left = await run('SELECT id FROM users WHERE team_id = $1 ORDER BY id', [teamId]);
  if (!left.length) {
    // Nobody left: remove the team unless it has contest results that should stay on the books.
    const entries = await run('SELECT 1 FROM entries WHERE team_id = $1 LIMIT 1', [teamId]);
    if (!entries.length) await run('DELETE FROM teams WHERE id = $1', [teamId]);
    else await run('UPDATE teams SET captain_id = NULL WHERE id = $1', [teamId]);
  } else {
    await run('UPDATE teams SET captain_id = $1 WHERE id = $2 AND (captain_id IS NULL OR captain_id = $3)', [left[0].id, teamId, userId]);
  }
  return teamId;
}

async function assertTeamUnlocked(teamId, run) {
  const running = await teamInRunningContest(teamId, run);
  if (running) throw fail('Your team is in the middle of "' + running + '". Team changes are possible again when it ends.');
}

export async function leaveTeam(p) {
  const u = await requireUser(p);
  if (!u.team_id) return { ok: true };
  await tx(async (run) => {
    await assertTeamUnlocked(u.team_id, run);
    await removeFromTeam(u.id, run);
  });
  return { ok: true };
}

async function requireCaptain(u) {
  if (!u.team_id) throw fail('You are not on a team.');
  const rows = await q('SELECT * FROM teams WHERE id = $1', [u.team_id]);
  if (!rows.length) throw fail('You are not on a team.');
  if (rows[0].captain_id !== u.id) throw fail('Only the team captain can do that.');
  return rows[0];
}

export async function renameTeam(p) {
  const u = await requireUser(p);
  const team = await requireCaptain(u);
  const name = checkTeamName(p.name);
  await assertTeamUnlocked(team.id);
  const rows = await q(
    `UPDATE teams SET name = $1, name_key = $2 WHERE id = $3
       AND NOT EXISTS (SELECT 1 FROM teams WHERE name_key = $2 AND id <> $3) RETURNING id`, [name, nameKey(name), team.id]);
  if (!rows.length) throw fail('There is already a team called "' + name + '".');
  return { ok: true };
}

export async function kickFromTeam(p) {
  const u = await requireUser(p);
  const team = await requireCaptain(u);
  const target = Number(p.userId);
  if (!target || target === u.id) throw fail('Choose a teammate to remove.');
  await tx(async (run) => {
    await assertTeamUnlocked(team.id, run);
    const rows = await run('SELECT id FROM users WHERE id = $1 AND team_id = $2', [target, team.id]);
    if (!rows.length) throw fail('That person is not on your team.');
    await removeFromTeam(target, run);
  });
  return { ok: true };
}

export async function refreshTeamCode(p) {
  const u = await requireUser(p);
  const team = await requireCaptain(u);
  await tx(async (run) => {
    const code = await newTeamCode(run);
    await run('UPDATE teams SET code = $1 WHERE id = $2', [code, team.id]);
  });
  return { ok: true };
}

export { publicUser };
