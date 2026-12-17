// Admin: the copy tool (Sheet -> Cloudflare), People, keys, Make live, and what the Sheet's script asks for.
import { CONTACTS, ARCHIVE, SERVER_VERSION } from './consts.js';
import { getMeta, setMeta, setMetaStmt, bumpStmt, randomHex, nowLondon } from './db.js';
import { PlainError, readPeople, readTab } from './radar.js';
import { callSheet, helperKey } from './sheet.js';
import { hubOn } from './hub.js';

const GO_LIVE_WORDS = 'CLIENT RADAR IS LIVE';
const count = async (env, sql, ...b) => ((await env.DB.prepare(sql).bind(...b).first()) || {}).n || 0;

export async function adminStatus(env, me) {
  let cal = null;
  try { cal = JSON.parse(await getMeta(env, 'cal', '')); } catch (e) {}
  return {
    server: SERVER_VERSION, env: String(env.ENV || ''), me: me.email,
    counts: {
      contacts: await count(env, `SELECT count(*) AS n FROM contacts WHERE tab = ?1`, CONTACTS),
      archive: await count(env, `SELECT count(*) AS n FROM contacts WHERE tab = ?1`, ARCHIVE),
      log: await count(env, `SELECT count(*) AS n FROM log`),
      people: await count(env, `SELECT count(*) AS n FROM people`),
      marks: await count(env, `SELECT count(*) AS n FROM marks`)
    },
    copied_at: await getMeta(env, 'copied_at', ''), copied_by: await getMeta(env, 'copied_by', ''),
    live_at: await getMeta(env, 'live_at', ''),
    sheet_connected: !!(await helperKey(env)), sheet_url: String(env.SHEET_URL || ''),
    hub: (await hubOn(env)) ? String(env.HUB_URL) : '', hub_url: String(env.HUB_URL || ''),
    calendars_at: cal && cal.at ? new Date(cal.at).toISOString() : '',
    gmail_at: await getMeta(env, 'last_sync', ''), backup_at: await getMeta(env, 'backup_at', '')
  };
}

/* ---- the copy tool ---- */
const chunk = (a, n) => { const out = []; for (let i = 0; i < a.length; i += n) out.push(a.slice(i, i + n)); return out; };
function insertJson(env, verb, table, cols, rows) {
  const sel = cols.map((c, i) => `json_extract(value, '$[${i}]')`).join(', ');
  return chunk(rows, 150).map(part => env.DB.prepare(`${verb} ${table} (${cols.map(c => '"' + c + '"').join(', ')}) SELECT ${sel} FROM json_each(?1)`).bind(JSON.stringify(part)));
}
const str = v => v === null || v === undefined ? '' : String(v);

export async function adminCopy(env, me) {
  if (await getMeta(env, 'live_at', '')) throw new PlainError('Client Radar is live on Cloudflare, so the copy tool is switched off for good.');
  const t0 = Date.now();
  const d = await callSheet(env, 'export', {}, 90000);
  const contacts = d.contacts || [], archive = d.archive || [], log = d.log || [], people = d.people || [], marks = d.marks || [];
  const noId = [...contacts, ...archive].filter(c => !/^ST-\d+$/.test(str(c.ID)));
  if (noId.length) throw new PlainError(noId.length + ' contacts in the Sheet have no ID, so nothing was copied. Open the Sheet\'s page once (it gives every contact an ID), then copy again.');
  const ids = new Set();
  for (const c of [...contacts, ...archive]) { if (ids.has(c.ID)) throw new PlainError('The ID ' + c.ID + ' is used twice in the Sheet, so nothing was copied.'); ids.add(c.ID); }

  const S = [];
  S.push(env.DB.prepare(`DELETE FROM contacts`), env.DB.prepare(`DELETE FROM people`), env.DB.prepare(`DELETE FROM log`), env.DB.prepare(`DELETE FROM marks`));
  // Rows go in as one JSON list per statement (json_each), so the whole copy is a handful of statements.
  const rows = [...contacts.map((c, i) => [c.ID, CONTACTS, i + 1, JSON.stringify(c)]), ...archive.map((c, i) => [c.ID, ARCHIVE, i + 1, JSON.stringify(c)])];
  const prow = people.map((p, i) => [str(p.id).toLowerCase(), str(p.name), str(p.email).toLowerCase(), p.login ? 1 : 0, p.owner ? 1 : 0, p.calendar ? 1 : 0, p.active ? 1 : 0, i + 1]);
  const lrow = log.map(r => [str(r.When).replace(/^'/, ''), str(r.Who), str(r.Action), str(r['Contact ID']), str(r.Contact), str(r.Field), str(r['Old value']), str(r['New value'])]);
  const mrow = marks.map(m => [str(m.Event), str(m.Meeting), str(m.Mark), str(m.By), str(m.When).replace(/^'/, '')]).filter(m => m[0]);
  S.push(...insertJson(env, 'INSERT INTO', 'contacts', ['id', 'tab', 'pos', 'data'], rows));
  S.push(...insertJson(env, 'INSERT INTO', 'people', ['id', 'name', 'email', 'login', 'owner', 'calendar', 'active', 'pos'], prow));
  S.push(...insertJson(env, 'INSERT INTO', 'log', ['at', 'who', 'action', 'contact_id', 'contact', 'field', 'old', 'new'], lrow));
  S.push(...insertJson(env, 'INSERT OR REPLACE INTO', 'marks', ['event', 'meeting', 'mark', 'by', 'at'], mrow));
  S.push(setMetaStmt(env, 'ignore', JSON.stringify(d.ignore || { emails: [], domains: [] })));
  S.push(setMetaStmt(env, 'last_sync', str(d.lastSync)));
  S.push(setMetaStmt(env, 'copied_at', new Date().toISOString()), setMetaStmt(env, 'copied_by', me.email));
  S.push(env.DB.prepare(`DELETE FROM meta WHERE key = 'cal'`), bumpStmt(env));
  // Keep the person copying signed in, if the Sheet gives them a different ID.
  S.push(env.DB.prepare(`UPDATE sessions SET person = COALESCE((SELECT id FROM people WHERE email = ?1), person) WHERE person = ?2`).bind(me.email, me.id));
  await env.DB.batch(S);

  // Check: every count, and every contact field for field.
  const back = { contacts: await readTab(env, CONTACTS), archive: await readTab(env, ARCHIVE) };
  const diff = [];
  const same = (a, b) => JSON.stringify(a) === JSON.stringify(b);
  contacts.forEach((c, i) => { if (!same(c, back.contacts[i])) diff.push(c.ID); });
  archive.forEach((c, i) => { if (!same(c, back.archive[i])) diff.push(c.ID); });
  const cf = (await adminStatus(env, me)).counts;
  const sheet = { contacts: contacts.length, archive: archive.length, log: log.length, people: people.length, marks: mrow.length };
  const ign = d.ignore || {};
  return {
    sheet, cf, ignore: (ign.emails || []).length + (ign.domains || []).length,
    fields_checked: back.contacts.length + back.archive.length, mismatched: diff.slice(0, 20), mismatched_count: diff.length,
    sheet_version: str(d.server), ms: Date.now() - t0
  };
}

/* ---- People ---- */
export async function adminPeople(env) {
  const rows = (await env.DB.prepare(`SELECT * FROM people ORDER BY pos, id`).all()).results;
  return { people: rows.map(p => ({ id: p.id, name: p.name, email: p.email, login: !!p.login, owner: !!p.owner, calendar: !!p.calendar, active: !!p.active, last_sign_in: p.last_sign_in })) };
}
export async function adminPersonSave(env, p) {
  const id = str(p.id).trim().toLowerCase();
  if (!/^[a-z0-9_-]{1,40}$/.test(id)) throw new PlainError('The ID must be short, lower case letters or numbers, like "amy".');
  const name = str(p.name).trim().slice(0, 100);
  if (!name) throw new PlainError('Give the person a name.');
  const email = str(p.email).trim().toLowerCase();
  const dom = str(env.ALLOWED_DOMAIN).toLowerCase();
  if (email && !(email.endsWith('@' + dom) && /^[^@\s]+@[^@\s]+$/.test(email))) throw new PlainError('Use their @' + dom + ' email.');
  if (p.login && !email) throw new PlainError('Someone who signs in needs their email.');
  const pos = ((await env.DB.prepare(`SELECT max(pos) AS m FROM people`).first()) || {}).m + 1 || 1;
  await env.DB.batch([
    env.DB.prepare(`INSERT INTO people (id, name, email, login, owner, calendar, active, pos) VALUES (?1, ?2, ?3, ?4, ?5, ?6, ?7, ?8)
      ON CONFLICT (id) DO UPDATE SET name = ?2, email = ?3, login = ?4, owner = ?5, calendar = ?6, active = ?7`)
      .bind(id, name, email, p.login ? 1 : 0, p.owner ? 1 : 0, p.calendar ? 1 : 0, p.active === false ? 0 : 1, pos),
    ...(p.login && p.active !== false ? [] : [env.DB.prepare(`DELETE FROM sessions WHERE person = ?1`).bind(id)]),
    env.DB.prepare(`DELETE FROM meta WHERE key = 'cal'`),
    bumpStmt(env)
  ]);
  return adminPeople(env);
}

/* ---- keys ---- */
export async function adminConnectSheet(env) {
  if (env.HELPER_KEY) throw new PlainError('This Worker has HELPER_KEY set as a secret, so change it in Cloudflare instead.');
  const key = 'crh_' + randomHex(24);
  await setMeta(env, 'helper_key', key);
  return { key, note: 'Shown once. Paste it into the Sheet: Extensions > Apps Script > Project Settings > Script Properties, as HELPER_KEY.' };
}
export async function adminHubKey(env, key) {
  key = str(key).trim();
  if (key && !/^sthub_[A-Za-z0-9_-]{10,200}$/.test(key)) throw new PlainError('That does not look like an ST Hub key (they start sthub_).');
  await setMeta(env, 'hub_key', key);
  return { hub: (await hubOn(env)) ? String(env.HUB_URL) : '' };
}

export async function adminGoLive(env, me, words) {
  if (str(words).trim().toUpperCase() !== GO_LIVE_WORDS) throw new PlainError('Type ' + GO_LIVE_WORDS + ' to switch the copy tool off.');
  if (await getMeta(env, 'live_at', '')) throw new PlainError('Already live.');
  if (!(await getMeta(env, 'copied_at', ''))) throw new PlainError('Copy from the Sheet first.');
  await setMeta(env, 'live_at', new Date().toISOString() + ' ' + me.email);
  return { live_at: await getMeta(env, 'live_at', '') };
}

/* ---- for the Sheet's script ---- */
export async function exportAll(env) {
  const all = async sql => (await env.DB.prepare(sql).all()).results;
  const out = {
    app: 'Client Radar', version: SERVER_VERSION, env: String(env.ENV || ''), at: new Date().toISOString(),
    contacts: await readTab(env, CONTACTS), archive: await readTab(env, ARCHIVE),
    people: await all(`SELECT id, name, email, login, owner, calendar, active, pos FROM people ORDER BY pos`),
    log: await all(`SELECT * FROM log ORDER BY seq`), marks: await all(`SELECT * FROM marks`),
    ignore: await getMeta(env, 'ignore', '{}')
  };
  await setMeta(env, 'backup_at', out.at);
  return out;
}

/** A and B tier contacts with an email: what the daily Gmail check looks at. */
export async function gmailList(env) {
  return { contacts: (await readTab(env, CONTACTS)).filter(c => /^[AB]$/i.test(str(c.Tier).trim()) && /^[^@\s]+@[^@\s]+\.[^@\s]+$/.test(str(c.Email).trim())).map(c => ({ id: c.ID, email: str(c.Email).trim().toLowerCase() })) };
}
export async function gmailSave(env, results, done) {
  const S = [];
  for (const r of (Array.isArray(results) ? results : []).slice(0, 400)) {
    const row = await env.DB.prepare(`SELECT data FROM contacts WHERE id = ?1`).bind(str(r.id)).first();
    if (!row || !/^\d{4}-\d{2}-\d{2}$/.test(str(r.last))) continue;
    const c = JSON.parse(row.data);
    c['Last email'] = str(r.last); c['Last email from'] = str(r.from); c.Chases = str(r.chases);
    S.push(env.DB.prepare(`UPDATE contacts SET data = ?2 WHERE id = ?1`).bind(c.ID, JSON.stringify(c)));
  }
  if (done) S.push(setMetaStmt(env, 'last_sync', new Date().toISOString()));
  if (S.length) await env.DB.batch([...S, bumpStmt(env)]);
  return { saved: S.length - (done ? 1 : 0) };
}
