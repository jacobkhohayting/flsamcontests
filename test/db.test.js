import { test } from 'node:test';
import assert from 'node:assert/strict';
import { findDatabaseUrl, poolConfig, isConnectionError, NoDatabaseError } from '../server/db.js';
import { errorResponse } from '../server/core.js';
import { isCorrect, normalizeAnswer } from '../server/grading.js';
import { seededOrder, slug, randomCode } from '../server/util.js';
import { randomBytes } from 'node:crypto';

test('finds the database connection string whatever the provider calls it', () => {
  assert.equal(findDatabaseUrl({}), null);
  assert.equal(findDatabaseUrl({ FOO: 'bar', HOME: '/x' }), null);
  // Neon through the Vercel Marketplace
  assert.equal(findDatabaseUrl({
    DATABASE_URL: 'postgresql://u:p@ep-x-pooler.us-east-1.aws.neon.tech/neondb?sslmode=require',
    DATABASE_URL_UNPOOLED: 'postgresql://u:p@ep-x.us-east-1.aws.neon.tech/neondb?sslmode=require',
    POSTGRES_URL: 'postgres://u:p@ep-x-pooler.us-east-1.aws.neon.tech/neondb',
    POSTGRES_URL_NON_POOLING: 'postgres://u:p@ep-x.us-east-1.aws.neon.tech/neondb',
    PGHOST: 'ep-x-pooler.us-east-1.aws.neon.tech',
  }).name, 'DATABASE_URL');
  // Supabase
  assert.equal(findDatabaseUrl({
    POSTGRES_URL_NON_POOLING: 'postgres://u:p@db.supabase.co:5432/postgres',
    POSTGRES_PRISMA_URL: 'postgres://u:p@pooler.supabase.com:6543/postgres?pgbouncer=true',
    POSTGRES_URL: 'postgres://u:p@pooler.supabase.com:6543/postgres',
  }).name, 'POSTGRES_URL');
  // a custom prefix chosen in the dashboard
  assert.equal(findDatabaseUrl({ CONTEST_DATABASE_URL_UNPOOLED: 'postgres://a/b', CONTEST_DATABASE_URL: 'postgres://c/d' }).name, 'CONTEST_DATABASE_URL');
  // only an unpooled one: still better than nothing
  assert.equal(findDatabaseUrl({ DATABASE_URL_UNPOOLED: 'postgres://a/b' }).name, 'DATABASE_URL_UNPOOLED');
  // things that are not Postgres URLs are ignored
  assert.equal(findDatabaseUrl({ DATABASE_URL: 'mysql://x', PRISMA_DATABASE_URL: 'prisma+postgres://accelerate' }), null);
});

test('connection options: TLS everywhere except this machine', () => {
  let c = poolConfig('postgresql://us%40er:p%2Fw%3Ard@ep-x-pooler.us-east-1.aws.neon.tech/neondb?sslmode=require&channel_binding=require').cfg;
  assert.equal(c.host, 'ep-x-pooler.us-east-1.aws.neon.tech');
  assert.equal(c.user, 'us@er');
  assert.equal(c.password, 'p/w:rd');
  assert.equal(c.database, 'neondb');
  assert.equal(c.port, 5432);
  assert.deepEqual(c.ssl, { rejectUnauthorized: true });
  assert.deepEqual(poolConfig('postgres://u:p@db.example.com:6543/postgres').cfg.ssl, { rejectUnauthorized: true });
  assert.equal(poolConfig('postgres://u:p@db.example.com:6543/postgres').cfg.port, 6543);
  assert.equal(poolConfig('postgres://u@localhost:5432/x').cfg.ssl, false);
  assert.equal(poolConfig('postgres://u@127.0.0.1/x').cfg.ssl, false);
  assert.equal(poolConfig('postgres://u@db.example.com/x?sslmode=disable').cfg.ssl, false);
  assert.deepEqual(poolConfig('postgres://u@db.example.com/x?sslmode=no-verify').cfg.ssl, { rejectUnauthorized: false });
  assert.deepEqual(poolConfig('postgres://u@db.example.com/x', true).cfg.ssl, { rejectUnauthorized: false });
  assert.equal(poolConfig('postgres://u@db.example.com/x?sslmode=verify-full').strictTls, true);
  assert.equal(poolConfig('postgres://u@h/x?options=endpoint%3Dep-abc').cfg.options, 'endpoint=ep-abc');
});

test('errors become messages a person can act on', () => {
  const noDb = errorResponse(new NoDatabaseError(), 'status');
  assert.equal(noDb.setup, 'database');
  assert.match(noDb.error, /Storage/);
  const conn = errorResponse(Object.assign(new Error('Connection terminated unexpectedly'), {}), 'me');
  assert.equal(conn.retry, true);
  assert.equal(isConnectionError({ code: 'ECONNRESET' }), true);
  assert.equal(isConnectionError({ code: '23505' }), false);
  const generic = errorResponse(new Error('relation "secret_table" does not exist'), 'x');
  assert.doesNotMatch(generic.error, /secret_table/, 'internal details are not shown to visitors');
});

test('answer checking behaves exactly like the old site', () => {
  const same = [
    ['42', '42'], [' 42. ', '42'], ['$42$', '42'], ['+42', '42'], ['42.0', '42'], ['1,000', '1000'],
    ['\\frac{1}{2}', '1/2'], ['\\dfrac{1}{2}', '1/2'], ['\\tfrac12', '1/2'], ['\\frac{\\pi}{4}', 'pi/4'], ['0.5', '1/2|0.5'],
    ['2\\sqrt{5}', '2\\sqrt5'], ['2sqrt(5)', '2\\sqrt{5}'], ['SQRT5', '\\sqrt{5}'], ['45^\\circ', '45'], ['45°', '45'],
    ['x^{2}', 'x^2'], ['\\text{none}', 'none'], ['PI', '\\pi'], ['\\left(1,2\\right)', '(1,2)'], ['3 \\cdot 4', '3*4'],
    ['\\infty', 'inf'], ['x \\le 3', 'x<=3'], ['x\\le3', 'x<=3'], ['3\\cdot4', '3*4'], ['\\dfrac34', '3/4'], ['90^\\circ', '90'], ['50\\%', '50%'], ['\\frac{x+1}{2}', '(x+1)/2'], ['1e3', '1000'],
  ];
  same.forEach(([given, accepted]) => assert.equal(isCorrect(given, accepted), true, given + ' should match ' + accepted));
  const different = [['', ''], ['', '5'], ['5', ''], ['2/4', '1/2'], ['root5', '\\sqrt{5}'], ['√5', '\\sqrt{5}'], ['π', '\\pi'], ['4', '5|6'], ['1/2', '0.5']];
  different.forEach(([given, accepted]) => assert.equal(isCorrect(given, accepted), false, given + ' should NOT match ' + accepted));
  assert.equal(normalizeAnswer('\\frac{1}{2}'), '1/2');
});

test('small helpers', () => {
  assert.deepEqual(seededOrder(5, 42), seededOrder(5, 42));
  assert.deepEqual(seededOrder(8, 7).slice().sort(), [0, 1, 2, 3, 4, 5, 6, 7]);
  assert.equal(slug('  Fall Guts — 2026 (Très bien!) '), 'fall-guts-2026-tres-bien');
  assert.equal(slug('!!!'), '');
  for (let i = 0; i < 50; i++) assert.match(randomCode(6, randomBytes), /^[ABCDEFGHJKMNPQRSTUVWXYZ23456789]{6}$/);
});
