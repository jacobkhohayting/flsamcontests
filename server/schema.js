// Creates and upgrades the database tables. Runs by itself the first time the site is used after a deployment;
// there is nothing to run by hand.

import { randomBytes } from 'node:crypto';
import { q, tx } from './db.js';
import { now, randomCode } from './util.js';

// Each entry upgrades the database by one version. Never edit an entry that has shipped: add a new one.
const MIGRATIONS = [
  // ---- version 1 ----
  `
  CREATE TABLE IF NOT EXISTS teams (
    id bigserial PRIMARY KEY,
    name text NOT NULL,
    name_key text NOT NULL UNIQUE,
    code text NOT NULL UNIQUE,
    captain_id bigint,
    created_at bigint NOT NULL
  );

  CREATE TABLE IF NOT EXISTS users (
    id bigserial PRIMARY KEY,
    username text NOT NULL,
    username_key text NOT NULL UNIQUE,
    name text NOT NULL,
    email text NOT NULL DEFAULT '',
    pass_hash text NOT NULL,
    team_id bigint REFERENCES teams(id) ON DELETE SET NULL,
    token_version integer NOT NULL DEFAULT 0,
    created_at bigint NOT NULL,
    created_by text NOT NULL DEFAULT 'self',
    consent_at bigint,
    last_seen bigint
  );
  CREATE INDEX IF NOT EXISTS users_team_idx ON users(team_id);

  CREATE TABLE IF NOT EXISTS contests (
    id text PRIMARY KEY,
    title text NOT NULL,
    format text NOT NULL,
    listed boolean NOT NULL DEFAULT false,
    passcode text NOT NULL DEFAULT '',
    start_time bigint,
    duration_min integer NOT NULL DEFAULT 60,
    rounds integer NOT NULL DEFAULT 1,
    per_round integer NOT NULL DEFAULT 3,
    options jsonb NOT NULL DEFAULT '{}'::jsonb,
    rules text NOT NULL DEFAULT '',
    results_published boolean NOT NULL DEFAULT false,
    finalized_at bigint,
    created_at bigint NOT NULL,
    updated_at bigint NOT NULL
  );

  CREATE TABLE IF NOT EXISTS problems (
    contest_id text NOT NULL REFERENCES contests(id) ON DELETE CASCADE,
    round integer NOT NULL,
    n integer NOT NULL,
    body text NOT NULL DEFAULT '',
    answers text NOT NULL DEFAULT '',
    points integer NOT NULL DEFAULT 1,
    solution text NOT NULL DEFAULT '',
    image text NOT NULL DEFAULT '',
    image_source text NOT NULL DEFAULT '',
    updated_at bigint NOT NULL,
    PRIMARY KEY (contest_id, round, n)
  );

  CREATE TABLE IF NOT EXISTS entries (
    id bigserial PRIMARY KEY,
    contest_id text NOT NULL REFERENCES contests(id) ON DELETE CASCADE,
    team_id bigint REFERENCES teams(id) ON DELETE CASCADE,
    user_id bigint REFERENCES users(id) ON DELETE CASCADE,
    label text NOT NULL,
    created_at bigint NOT NULL,
    CHECK ((team_id IS NULL) <> (user_id IS NULL))
  );
  CREATE UNIQUE INDEX IF NOT EXISTS entries_team_uq ON entries(contest_id, team_id) WHERE team_id IS NOT NULL;
  CREATE UNIQUE INDEX IF NOT EXISTS entries_user_uq ON entries(contest_id, user_id) WHERE user_id IS NOT NULL;

  CREATE TABLE IF NOT EXISTS entry_members (
    entry_id bigint NOT NULL REFERENCES entries(id) ON DELETE CASCADE,
    user_id bigint NOT NULL REFERENCES users(id) ON DELETE CASCADE,
    name text NOT NULL,
    joined_at bigint NOT NULL,
    pledged_at bigint,
    PRIMARY KEY (entry_id, user_id)
  );
  CREATE INDEX IF NOT EXISTS entry_members_user_idx ON entry_members(user_id);

  CREATE TABLE IF NOT EXISTS submissions (
    entry_id bigint NOT NULL REFERENCES entries(id) ON DELETE CASCADE,
    round integer NOT NULL,
    answers jsonb NOT NULL,
    auto jsonb NOT NULL,
    manual jsonb NOT NULL,
    submitted_at bigint NOT NULL,
    submitted_by bigint,
    final boolean NOT NULL DEFAULT false,
    PRIMARY KEY (entry_id, round)
  );

  CREATE TABLE IF NOT EXISTS drafts (
    entry_id bigint NOT NULL REFERENCES entries(id) ON DELETE CASCADE,
    round integer NOT NULL,
    n integer NOT NULL,
    value text NOT NULL DEFAULT '',
    stamp bigint NOT NULL DEFAULT 0,
    device text NOT NULL DEFAULT '',
    user_id bigint,
    PRIMARY KEY (entry_id, round, n)
  );

  CREATE TABLE IF NOT EXISTS presence (
    entry_id bigint NOT NULL REFERENCES entries(id) ON DELETE CASCADE,
    user_id bigint NOT NULL,
    device text NOT NULL,
    info text NOT NULL DEFAULT '',
    first_seen bigint NOT NULL,
    last_seen bigint NOT NULL,
    PRIMARY KEY (entry_id, user_id, device)
  );

  CREATE TABLE IF NOT EXISTS events (
    id bigserial PRIMARY KEY,
    contest_id text NOT NULL REFERENCES contests(id) ON DELETE CASCADE,
    entry_id bigint NOT NULL REFERENCES entries(id) ON DELETE CASCADE,
    user_id bigint,
    device text NOT NULL DEFAULT '',
    kind text NOT NULL,
    at bigint NOT NULL,
    dur integer NOT NULL DEFAULT 0,
    detail jsonb NOT NULL DEFAULT '{}'::jsonb,
    client_id text UNIQUE
  );
  CREATE INDEX IF NOT EXISTS events_entry_idx ON events(entry_id, at);
  CREATE INDEX IF NOT EXISTS events_contest_idx ON events(contest_id, at);

  CREATE TABLE IF NOT EXISTS rate_limits (
    key text PRIMARY KEY,
    count integer NOT NULL,
    reset_at bigint NOT NULL
  );
  `,
];

export const SCHEMA_VERSION = MIGRATIONS.length;

let readyPromise = null;

/** Make sure the tables exist and are up to date. Cheap after the first call on an instance. */
export function ready() {
  if (!readyPromise) {
    readyPromise = migrate().catch((err) => { readyPromise = null; throw err; });
  }
  return readyPromise;
}

export function __resetSchemaState() { readyPromise = null; }

async function currentVersion(run) {
  try {
    const rows = await run("SELECT value FROM meta WHERE key = 'schema_version'");
    return rows.length ? Number(rows[0].value) || 0 : 0;
  } catch (err) {
    if (err && err.code === '42P01') return -1;    // the meta table does not exist yet: brand-new database
    throw err;
  }
}

async function migrate() {
  if ((await currentVersion(q)) >= SCHEMA_VERSION) return;
  await tx(async (run) => {
    // Several instances can start at the same moment; only one of them may create the tables.
    await run('SELECT pg_advisory_xact_lock(727274001)');
    await run('CREATE TABLE IF NOT EXISTS meta (key text PRIMARY KEY, value jsonb NOT NULL)');
    const rows = await run("SELECT value FROM meta WHERE key = 'schema_version'");
    let version = rows.length ? Number(rows[0].value) || 0 : 0;
    while (version < SCHEMA_VERSION) {
      await run(MIGRATIONS[version]);
      version++;
    }
    await run(
      "INSERT INTO meta (key, value) VALUES ('schema_version', $1::jsonb) ON CONFLICT (key) DO UPDATE SET value = EXCLUDED.value",
      [JSON.stringify(version)]);
    // A random secret used to sign login tokens. Created once and kept in the database.
    await run(
      "INSERT INTO meta (key, value) VALUES ('secret', $1::jsonb) ON CONFLICT (key) DO NOTHING",
      [JSON.stringify(randomBytes(32).toString('hex'))]);
    await run(
      "INSERT INTO meta (key, value) VALUES ('created_at', $1::jsonb) ON CONFLICT (key) DO NOTHING",
      [JSON.stringify(now())]);
    // A brand-new site lets people sign up only with a registration code, so strangers cannot create accounts.
    // The organizer sees (and can change) the code on the admin page.
    await run(
      "INSERT INTO meta (key, value) VALUES ('settings', $1::jsonb) ON CONFLICT (key) DO NOTHING",
      [JSON.stringify({ signup: 'code', signupCode: randomCode(8, randomBytes) })]);
  });
}
