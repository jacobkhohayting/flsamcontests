// Site-wide settings (edited on the admin page) and the signing secret. Both live in the `meta` table.

import { q } from './db.js';
import { ready } from './schema.js';
import { str, int, bool, now } from './util.js';

export const DEFAULT_SETTINGS = {
  siteName: 'Math Contests',
  // Who may create an account: 'open' (anyone), 'code' (anyone who knows the registration code), 'closed' (only organizers).
  signup: 'closed',
  signupCode: '',
  // Ask for an email address at sign-up? 'off' | 'optional' | 'required'
  emailMode: 'off',
  emailLabel: 'Parent/guardian or coach email',
  nameHint: 'Your real name, so the organizers know who you are.',
  // Sign-up shows "I am 13 or older, or my parent/guardian has given permission" and requires it to be ticked.
  requirePermission: true,
  maxTeamSize: 4,                 // 0 = no limit
  organizerName: '',
  organizerContact: '',
  // Automatic deletion: integrity logs this many days after a contest ends; accounts this many days after they were last used (0 = keep).
  retainIntegrityDays: 30,
  retainAccountDays: 365,
  // Secret key for the read-only spreadsheet links (=IMPORTDATA). Empty = links are switched off.
  exportKey: '',
  privacyExtra: '',
};

let cache = null;        // { at, settings }
let secretCache = null;
const TTL_MS = Number(process.env.CONTEST_CACHE_MS || 3000);

export function sanitizeSettings(input, base) {
  const s = Object.assign({}, base || DEFAULT_SETTINGS);
  const i = input || {};
  if (i.siteName !== undefined) s.siteName = str(i.siteName, 80) || DEFAULT_SETTINGS.siteName;
  if (i.signup !== undefined) s.signup = ['open', 'code', 'closed'].includes(i.signup) ? i.signup : s.signup;
  if (i.signupCode !== undefined) s.signupCode = str(i.signupCode, 60);
  if (i.emailMode !== undefined) s.emailMode = ['off', 'optional', 'required'].includes(i.emailMode) ? i.emailMode : s.emailMode;
  if (i.emailLabel !== undefined) s.emailLabel = str(i.emailLabel, 80) || DEFAULT_SETTINGS.emailLabel;
  if (i.nameHint !== undefined) s.nameHint = str(i.nameHint, 200);
  if (i.requirePermission !== undefined) s.requirePermission = bool(i.requirePermission);
  if (i.maxTeamSize !== undefined) s.maxTeamSize = int(i.maxTeamSize, 4, 0, 50);
  if (i.organizerName !== undefined) s.organizerName = str(i.organizerName, 120);
  if (i.organizerContact !== undefined) s.organizerContact = str(i.organizerContact, 200);
  if (i.retainIntegrityDays !== undefined) s.retainIntegrityDays = int(i.retainIntegrityDays, 30, 0, 3650);
  if (i.retainAccountDays !== undefined) s.retainAccountDays = int(i.retainAccountDays, 365, 0, 3650);
  if (i.privacyExtra !== undefined) s.privacyExtra = str(i.privacyExtra, 4000);
  if (s.signup === 'code' && !s.signupCode) s.signup = 'closed';   // "code" without a code would lock everyone out silently
  return s;
}

export async function getSettings(fresh) {
  if (!fresh && cache && now() - cache.at < TTL_MS) return cache.settings;
  await ready();
  const rows = await q("SELECT value FROM meta WHERE key = 'settings'");
  const stored = rows.length && rows[0].value && typeof rows[0].value === 'object' ? rows[0].value : {};
  const settings = Object.assign({}, DEFAULT_SETTINGS, stored);
  cache = { at: now(), settings };
  return settings;
}

export async function saveSettings(settings) {
  await ready();
  await q(
    "INSERT INTO meta (key, value) VALUES ('settings', $1::jsonb) ON CONFLICT (key) DO UPDATE SET value = EXCLUDED.value",
    [JSON.stringify(settings)]);
  cache = { at: now(), settings };
  return settings;
}

/** What any visitor may know about the site (shown on the login and privacy pages). */
export function publicSettings(s) {
  return {
    siteName: s.siteName,
    signup: s.signup,                    // 'open' | 'code' | 'closed'
    emailMode: s.emailMode,
    emailLabel: s.emailLabel,
    nameHint: s.nameHint,
    requirePermission: s.requirePermission,
    maxTeamSize: s.maxTeamSize,
    organizerName: s.organizerName,
    organizerContact: s.organizerContact,
    retainIntegrityDays: s.retainIntegrityDays,
    retainAccountDays: s.retainAccountDays,
    privacyExtra: s.privacyExtra,
  };
}

/** The secret that signs login tokens: SESSION_SECRET if the organizer set one, otherwise the random one in the database. */
export async function getSecret() {
  if (process.env.SESSION_SECRET) return process.env.SESSION_SECRET;
  if (secretCache) return secretCache;
  await ready();
  const rows = await q("SELECT value FROM meta WHERE key = 'secret'");
  if (!rows.length) throw new Error('The signing secret is missing from the database.');
  secretCache = String(rows[0].value);
  return secretCache;
}

export function __resetSettingsCache() { cache = null; secretCache = null; }
