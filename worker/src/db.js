// The database. Contacts keep the Sheet's shape: one row per contact, its columns kept as a JSON object with the
// Sheet's column names, so the page gets exactly what it got from the Sheet. tab = 'Contacts' or 'Archive'.
export const SCHEMA_VERSION = 2;

const TABLES = [
  `CREATE TABLE IF NOT EXISTS contacts (id TEXT PRIMARY KEY, tab TEXT NOT NULL DEFAULT 'Contacts', pos INTEGER NOT NULL DEFAULT 0, data TEXT NOT NULL)`,
  `CREATE INDEX IF NOT EXISTS contacts_tab ON contacts (tab, pos)`,
  `CREATE TABLE IF NOT EXISTS people (id TEXT PRIMARY KEY, name TEXT NOT NULL DEFAULT '', email TEXT NOT NULL DEFAULT '',
    login INTEGER NOT NULL DEFAULT 0, owner INTEGER NOT NULL DEFAULT 0, calendar INTEGER NOT NULL DEFAULT 0,
    active INTEGER NOT NULL DEFAULT 1, pos INTEGER NOT NULL DEFAULT 0, last_sign_in TEXT NOT NULL DEFAULT '')`,
  `CREATE TABLE IF NOT EXISTS sessions (hash TEXT PRIMARY KEY, person TEXT NOT NULL, expires INTEGER NOT NULL)`,
  `CREATE TABLE IF NOT EXISTS log (seq INTEGER PRIMARY KEY AUTOINCREMENT, at TEXT NOT NULL DEFAULT '', who TEXT NOT NULL DEFAULT '',
    action TEXT NOT NULL DEFAULT '', contact_id TEXT NOT NULL DEFAULT '', contact TEXT NOT NULL DEFAULT '', field TEXT NOT NULL DEFAULT '',
    old TEXT NOT NULL DEFAULT '', new TEXT NOT NULL DEFAULT '')`,
  `CREATE TABLE IF NOT EXISTS marks (event TEXT PRIMARY KEY, meeting TEXT NOT NULL DEFAULT '', mark TEXT NOT NULL DEFAULT '',
    by TEXT NOT NULL DEFAULT '', at TEXT NOT NULL DEFAULT '')`,
  // LinkedIn, per person of ours: who = the contact's ID, or the guest's email while they are not on the radar.
  `CREATE TABLE IF NOT EXISTS linkedin (person TEXT NOT NULL, who TEXT NOT NULL, status TEXT NOT NULL, name TEXT NOT NULL DEFAULT '',
    at TEXT NOT NULL DEFAULT '', PRIMARY KEY (person, who))`,
  `CREATE TABLE IF NOT EXISTS meta (key TEXT PRIMARY KEY, value TEXT NOT NULL)`
];

let ready = 0;
export async function ensureSchema(env) {
  if (ready === SCHEMA_VERSION) return;
  const r = await env.DB.prepare(`SELECT value FROM meta WHERE key = 'schema'`).first().catch(() => null);
  if (!r || Number(r.value) < SCHEMA_VERSION) {
    await env.DB.batch(TABLES.map(sql => env.DB.prepare(sql)));
    await setMeta(env, 'schema', String(SCHEMA_VERSION));
  }
  ready = SCHEMA_VERSION;
}

export async function getMeta(env, key, dflt = '') {
  const r = await env.DB.prepare(`SELECT value FROM meta WHERE key = ?1`).bind(key).first();
  return r ? r.value : dflt;
}
export const setMetaStmt = (env, key, value) =>
  env.DB.prepare(`INSERT INTO meta (key, value) VALUES (?1, ?2) ON CONFLICT (key) DO UPDATE SET value = ?2`).bind(key, String(value));
export const setMeta = (env, key, value) => setMetaStmt(env, key, value).run();

/** The data version the page polls. Every saved change adds one, so open pages know to reload. */
export const dataVersion = async env => Number(await getMeta(env, 'v', '0')) || 0;
export const bumpStmt = env =>
  env.DB.prepare(`INSERT INTO meta (key, value) VALUES ('v', '1') ON CONFLICT (key) DO UPDATE SET value = CAST(CAST(value AS INTEGER) + 1 AS TEXT)`);

export function randomHex(bytes = 32) {
  const b = crypto.getRandomValues(new Uint8Array(bytes));
  return Array.from(b, x => x.toString(16).padStart(2, '0')).join('');
}
export async function sha256(s) {
  const d = await crypto.subtle.digest('SHA-256', new TextEncoder().encode(String(s)));
  return Array.from(new Uint8Array(d), x => x.toString(16).padStart(2, '0')).join('');
}
export function safeEq(a, b) {
  a = String(a); b = String(b);
  if (a.length !== b.length) return false;
  let d = 0;
  for (let i = 0; i < a.length; i++) d |= a.charCodeAt(i) ^ b.charCodeAt(i);
  return d === 0;
}

/* ---- London dates, the way the Sheet wrote them ---- */
const LONDON = new Intl.DateTimeFormat('en-GB', { timeZone: 'Europe/London', year: 'numeric', month: '2-digit', day: '2-digit', hour: '2-digit', minute: '2-digit', hourCycle: 'h23', weekday: 'short' });
function parts(d) {
  const o = {};
  for (const p of LONDON.formatToParts(d)) o[p.type] = p.value;
  return o;
}
export const ymdLondon = (d = new Date()) => { const p = parts(d); return `${p.year}-${p.month}-${p.day}`; };
export const today = () => ymdLondon(new Date());
export const nowLondon = (d = new Date()) => { const p = parts(d); return `${p.year}-${p.month}-${p.day} ${p.hour}:${p.minute}`; };
export const hmLondon = d => { const p = parts(d); return `${p.hour}:${p.minute}`; };
/** 1 = Monday ... 7 = Sunday, in London. */
export const dowLondon = (d = new Date()) => ({ Mon: 1, Tue: 2, Wed: 3, Thu: 4, Fri: 5, Sat: 6, Sun: 7 })[parts(d).weekday];
export const ukDate = ymd => { const m = /^(\d{4})-(\d{2})-(\d{2})$/.exec(ymd || ''); return m ? `${m[3]}/${m[2]}/${m[1]}` : ymd; };
export function addDays(ymd, n) {
  const m = /^(\d{4})-(\d{2})-(\d{2})$/.exec(ymd);
  return new Date(Date.UTC(+m[1], +m[2] - 1, +m[3] + n)).toISOString().slice(0, 10);
}
