// Contacts, Archive, Log, ignore lists and meeting marks: Code.gs 2.4.0's rules, on the database.
import {
  CONTACTS, ARCHIVE, DATE_COLS, CONTACT_COLS, EDITABLE, BULK_FIELDS, TYPES, PROSPECT_STATUS, TIERS, LEAD_SOURCES,
  RECONNECT, STATUS, TESTI, FREE_MAIL, MARKS_ALLOWED, LINKEDIN_MARKS, SERVER_VERSION
} from './consts.js';
import { getMeta, setMeta, bumpStmt, today, nowLondon, ukDate } from './db.js';

export class PlainError extends Error {}
const has = (o, k) => Object.prototype.hasOwnProperty.call(o, k);

/* ---- people ---- */
export async function readPeople(env) {
  const rows = (await env.DB.prepare(`SELECT * FROM people ORDER BY pos, id`).all()).results;
  return rows.map(p => ({ id: p.id, name: p.name, email: p.email, login: !!p.login, owner: !!p.owner, calendar: !!p.calendar, active: !!p.active }));
}
export const publicPerson = p => ({ id: p.id, name: p.name, owner: p.owner, login: p.login, calendar: p.calendar });

/* ---- names and companies ---- */
export const normName = s => String(s || '').toLowerCase().replace(/\(.*?\)/g, '').replace(/[^a-z0-9 ]/g, '').replace(/\s+/g, ' ').trim();
export function flipComma(s) {
  const m = /^([^,]+),\s*([^,]+)$/.exec(String(s || '').trim());
  return m ? m[2].trim() + ' ' + m[1].trim() : String(s || '').trim();
}
export function nameKeys(s) {
  const n = normName(flipComma(s)), w = n.split(' ').filter(Boolean), keys = [];
  if (n) keys.push(n);
  if (w.length > 2) keys.push(w[0] + ' ' + w[w.length - 1]);
  return keys;
}
export const domainOf = email => String(email).toLowerCase().split('@')[1] || '';
export function companyFromDomain(d) {
  if (!d || FREE_MAIL.includes(d)) return '';
  const stem = d.replace(/\.(co|com|org|net|ac|gov)\.[a-z]{2}$/, '').replace(/\.[a-z]{2,}$/, '').split('.').pop();
  return stem.charAt(0).toUpperCase() + stem.slice(1);
}
export const nameFromEmail = email => String(email).split('@')[0].replace(/[._\-]+/g, ' ').replace(/\b\w/g, c => c.toUpperCase());
export function isAutomated(email) {
  return /(^|[._\-])(no[._\-]?reply|do[._\-]?not[._\-]?reply|donotreply|mailer[._\-]?daemon|bounces?|notifications?|calendar[._\-]?notification)([._\-]|@)/.test(email) ||
    /@(resource|group)\.calendar\.google\.com$/.test(email);
}

/* ---- contacts ---- */
export async function readTab(env, tab) {
  const rows = (await env.DB.prepare(`SELECT data FROM contacts WHERE tab = ?1 ORDER BY pos`).bind(tab).all()).results;
  return rows.map(r => JSON.parse(r.data));
}
async function readOne(env, id) {
  const r = await env.DB.prepare(`SELECT tab, pos, data FROM contacts WHERE id = ?1`).bind(String(id || '')).first();
  return r ? { tab: r.tab, pos: r.pos, c: JSON.parse(r.data) } : null;
}
const saveStmt = (env, c, tab, pos) =>
  env.DB.prepare(`INSERT INTO contacts (id, tab, pos, data) VALUES (?1, ?2, ?3, ?4) ON CONFLICT (id) DO UPDATE SET tab = ?2, pos = ?3, data = ?4`)
    .bind(c.ID, tab, pos, JSON.stringify(c));
const nextPos = async (env, tab) => ((await env.DB.prepare(`SELECT max(pos) AS m FROM contacts WHERE tab = ?1`).bind(tab).first()) || {}).m + 1 || 1;

const newId = n => 'ST-' + (n < 10000 ? ('000' + n).slice(-4) : String(n));
async function maxId(env) {
  const rows = (await env.DB.prepare(`SELECT id FROM contacts WHERE id LIKE 'ST-%'`).all()).results;
  let max = 0;
  for (const r of rows) { const m = /^ST-(\d+)$/.exec(r.id); if (m) max = Math.max(max, +m[1]); }
  return max;
}

/** A blank contact with every column, so the page always sees the same keys the Sheet gave it. */
const blank = () => Object.fromEntries(CONTACT_COLS.map(k => [k, '']));

/** Checks and tidies the fields the page sent. Unknown fields are ignored. */
function clean(f, people) {
  const out = {};
  for (const k of EDITABLE) {
    if (!has(f, k)) continue;
    let v = f[k] === null || f[k] === undefined ? '' : String(f[k]).trim().slice(0, 5000);
    if (k === 'Type' && v && !TYPES.includes(v)) throw new PlainError('Unknown type: ' + v);
    if (k === 'Prospect status' && v && !PROSPECT_STATUS.includes(v)) throw new PlainError('Unknown prospect status: ' + v);
    if (k === 'Tier') { v = v.toUpperCase(); if (v && !TIERS.includes(v)) throw new PlainError('Tier must be A, B or C.'); }
    if (k === 'Lead source' && v && !LEAD_SOURCES.includes(v)) throw new PlainError('Unknown lead source: ' + v);
    if (k === 'Owner') { v = v.toLowerCase(); if (v && !people.some(p => p.id === v)) throw new PlainError('Unknown owner: ' + v); }
    if (k === 'Last contacted' && v && !/^\d{4}-\d{2}-\d{2}$/.test(v)) throw new PlainError('Dates must be YYYY-MM-DD.');
    if (k === 'Email') v = v.toLowerCase();
    if (k === 'Name' && !v) throw new PlainError('A contact needs a name.');
    out[k] = v;
  }
  return out;
}

/** Log rows for one change. changes = [[field, old, new], ...]. */
export function logStmts(env, me, action, id, name, changes) {
  const at = nowLondon();
  return (changes && changes.length ? changes : [['', '', '']]).map(c =>
    env.DB.prepare(`INSERT INTO log (at, who, action, contact_id, contact, field, old, new) VALUES (?1, ?2, ?3, ?4, ?5, ?6, ?7, ?8)`)
      .bind(at, me ? me.name : 'Daily sync', action, String(id || ''), String(name || ''), c[0], String(c[1] ?? ''), String(c[2] ?? '')));
}

/* ---- client codes, from BOARD ---- */
let codeCache = { at: 0, val: null };
export async function codes(env) {
  if (codeCache.val && Date.now() - codeCache.at < 600e3) return codeCache.val;
  const out = { list: [], error: '' };
  try {
    if (!env.BOARD_DB) throw new Error('not connected');
    const rows = (await env.BOARD_DB.prepare(`SELECT "name", "code" FROM clients`).all()).results;
    for (const r of rows) {
      const n = String(r.name || '').trim(), c = String(r.code || '').trim();
      if (n && c && !/client code/i.test(c)) out.list.push({ name: n, code: c });
    }
    out.list.sort((a, b) => a.name.toLowerCase() < b.name.toLowerCase() ? -1 : 1);
  } catch (e) {
    out.error = 'Could not read the client list from BOARD (' + (e && e.message || e) + ').';
  }
  codeCache = { at: Date.now(), val: out };
  return out;
}
async function codeFor(env, company) {
  const n = normName(company);
  if (!n) return '';
  const hit = (await codes(env)).list.find(x => normName(x.name) === n);
  return hit ? hit.code : '';
}

export async function bootstrap(env, me) {
  const [people, contacts, archive, cd, lastSync] = await Promise.all([
    readPeople(env), readTab(env, CONTACTS), readTab(env, ARCHIVE), codes(env), getMeta(env, 'last_sync')
  ]);
  return {
    me: publicPerson(me),
    people: people.filter(p => p.active).map(publicPerson),
    contacts, archive, today: today(),
    lists: { types: TYPES, prospectStatus: PROSPECT_STATUS, tiers: TIERS, leadSources: LEAD_SOURCES, reconnect: RECONNECT, status: STATUS, testimonial: TESTI },
    codes: cd, lastSync, server: SERVER_VERSION
  };
}

export async function update(env, id, fields, me, action) {
  const row = await readOne(env, id);
  if (!row || row.tab !== CONTACTS) throw new PlainError('Contact not found. Someone may have archived them. Refresh to see the latest.');
  const cur = row.c;
  const get = k => cur[k] == null ? '' : String(cur[k]);
  const c = clean(fields || {}, await readPeople(env));
  if (has(c, 'Company') && c.Company !== get('Company')) {
    const was = get('Company');
    if (was) c['Job history'] = (get('Job history') ? get('Job history') + '\n' : '') + was + ' (until ' + ukDate(today()) + ')';
    if (!has(c, 'Client code')) c['Client code'] = await codeFor(env, c.Company);
  }
  if (c.Type === 'Client' && get('Type') !== 'Client') c['Prospect status'] = '';
  const changes = [];
  for (const k of Object.keys(c)) {
    const oldV = get(k), newV = c[k];
    if (String(oldV) === String(newV)) continue;
    cur[k] = newV;
    if (k !== 'Job history') changes.push([k, oldV, newV]);
  }
  if (changes.length) {
    cur.Updated = nowLondon(); cur['Updated by'] = me.id;
    await env.DB.batch([saveStmt(env, cur, CONTACTS, row.pos), ...logStmts(env, me, action, id, get('Name'), changes), bumpStmt(env)]);
  }
  return { contact: cur };
}

export async function addRows(env, rows, me) {
  const people = await readPeople(env);
  let max = await maxId(env), pos = await nextPos(env, CONTACTS);
  const known = {};
  const all = (await env.DB.prepare(`SELECT data FROM contacts`).all()).results.map(r => JSON.parse(r.data));
  for (const c of all) if (c.Email) known[String(c.Email).toLowerCase()] = c.Name;
  const added = [], skipped = [], stmts = [];
  for (const o of (Array.isArray(rows) ? rows : []).slice(0, 200)) {
    if (!o || !String(o.Name || '').trim()) continue;
    const c = clean(o, people);
    if (c.Email && known[c.Email]) { skipped.push({ name: c.Name, why: 'Already on the radar as ' + known[c.Email] }); continue; }
    if (!c.Owner && me.owner) c.Owner = me.id;
    if (c.Company && !c['Client code']) c['Client code'] = await codeFor(env, c.Company);
    if (c.Type === 'Client') c['Prospect status'] = '';
    if (o['Met by']) c['Met by'] = String(o['Met by']).replace(/[^a-z0-9_,-]/gi, '').slice(0, 200);
    c.ID = newId(++max);
    c.Added = today();
    c.Updated = nowLondon();
    c['Updated by'] = me.id;
    if (c.Email) known[c.Email] = c.Name;
    const obj = Object.assign(blank(), c);
    stmts.push(saveStmt(env, obj, CONTACTS, pos++));
    stmts.push(...logStmts(env, me, 'Added', obj.ID, obj.Name, [['Type', '', obj.Type || ''], ['Owner', '', obj.Owner || '']]));
    added.push(obj);
  }
  if (stmts.length) await env.DB.batch([...stmts, bumpStmt(env)]);
  return { added, skipped };
}

export async function bulk(env, ids, fields, me) {
  let f = {};
  for (const k of BULK_FIELDS) if (has(fields || {}, k)) f[k] = fields[k];
  f = clean(f, await readPeople(env));
  if (!Object.keys(f).length) throw new PlainError('Nothing to change.');
  const want = new Set((Array.isArray(ids) ? ids : []).map(String));
  const rows = (await env.DB.prepare(`SELECT id, pos, data FROM contacts WHERE tab = ?1`).bind(CONTACTS).all()).results;
  const when = nowLondon(), out = [], stmts = [];
  for (const r of rows) {
    if (!want.has(r.id)) continue;
    const c = JSON.parse(r.data), changes = [];
    for (const k of Object.keys(f)) {
      const oldV = c[k] == null ? '' : String(c[k]);
      if (oldV !== String(f[k])) { changes.push([k, oldV, f[k]]); c[k] = f[k]; }
    }
    if (f.Type === 'Client' && c['Prospect status']) { changes.push(['Prospect status', c['Prospect status'], '']); c['Prospect status'] = ''; }
    if (!changes.length) continue;
    c.Updated = when; c['Updated by'] = me.id;
    stmts.push(saveStmt(env, c, CONTACTS, r.pos), ...logStmts(env, me, 'Sorted', c.ID, c.Name, changes));
    out.push(c);
  }
  if (stmts.length) await env.DB.batch([...stmts, bumpStmt(env)]);
  return { contacts: out };
}

export async function move(env, id, fromTab, toTab, me, action) {
  const row = await readOne(env, id);
  if (!row || row.tab !== fromTab) throw new PlainError('Contact not found. Refresh to see the latest.');
  const c = row.c;
  c.Updated = nowLondon(); c['Updated by'] = me.id;
  await env.DB.batch([saveStmt(env, c, toTab, await nextPos(env, toTab)), ...logStmts(env, me, action, id, c.Name, []), bumpStmt(env)]);
  return { id, contact: c };
}

/* ---- To sort ignore lists ---- */
export async function getIgnore(env) {
  let o = {};
  try { o = JSON.parse(await getMeta(env, 'ignore', '{}')); } catch (e) {}
  return { emails: o.emails || [], domains: o.domains || [] };
}
export async function setIgnore(env, kind, value, on) {
  value = String(value || '').toLowerCase().trim();
  if (!value) throw new PlainError('Nothing to ignore.');
  if (kind !== 'email' && kind !== 'domain') throw new PlainError('Unknown ignore type');
  if (kind === 'domain' && FREE_MAIL.includes(value)) throw new PlainError('Cannot ignore a whole free email domain.');
  const ign = await getIgnore(env), key = kind === 'email' ? 'emails' : 'domains';
  const i = ign[key].indexOf(value);
  if (on && i < 0) ign[key].push(value);
  if (!on && i >= 0) ign[key].splice(i, 1);
  await env.DB.batch([env.DB.prepare(`INSERT INTO meta (key, value) VALUES ('ignore', ?1) ON CONFLICT (key) DO UPDATE SET value = ?1`).bind(JSON.stringify(ign)), bumpStmt(env)]);
  return ign;
}

/* ---- meeting marks ---- */
export async function readMarks(env) {
  const out = {};
  for (const r of (await env.DB.prepare(`SELECT * FROM marks`).all()).results) {
    if (r.event && MARKS_ALLOWED.includes(r.mark)) out[r.event] = { mark: r.mark, by: r.by, when: r.at };
  }
  return out;
}
export async function setMark(env, event, mark, title, me) {
  event = String(event || '').trim(); mark = String(mark || '').trim();
  if (!event) throw new PlainError('No meeting given.');
  if (mark && !MARKS_ALLOWED.includes(mark)) throw new PlainError('Unknown mark: ' + mark);
  if (!mark) { await env.DB.prepare(`DELETE FROM marks WHERE event = ?1`).bind(event).run(); return { event, mark: '' }; }
  await env.DB.prepare(`INSERT INTO marks (event, meeting, mark, by, at) VALUES (?1, ?2, ?3, ?4, ?5)
    ON CONFLICT (event) DO UPDATE SET meeting = ?2, mark = ?3, by = ?4, at = ?5`).bind(event, String(title || '').slice(0, 200), mark, me.name, nowLondon()).run();
  return { event, mark, by: me.name };
}

/* ---- LinkedIn: who each of us has connected with ---- */
export async function readLinkedin(env, me) {
  const rows = (await env.DB.prepare(`SELECT who, status, at FROM linkedin WHERE person = ?1`).bind(me.id).all()).results;
  return Object.fromEntries(rows.map(r => [r.who, { status: r.status, at: r.at }]));
}
/** Saves or clears one person. They may have been ticked by email before they had a contact ID, so both are cleared first. */
export async function setLinkedin(env, me, { id, email, name, status }) {
  id = String(id || '').trim(); email = String(email || '').toLowerCase().trim(); status = String(status || '');
  const who = id || email;
  if (!who) throw new PlainError('No person given.');
  if (status && !LINKEDIN_MARKS.includes(status)) throw new PlainError('Unknown LinkedIn status: ' + status);
  const S = [env.DB.prepare(`DELETE FROM linkedin WHERE person = ?1 AND who IN (?2, ?3)`).bind(me.id, who, email || who)];
  if (status) S.push(env.DB.prepare(`INSERT INTO linkedin (person, who, status, name, at) VALUES (?1, ?2, ?3, ?4, ?5)`).bind(me.id, who, status, String(name || '').slice(0, 200), nowLondon()));
  await env.DB.batch(S);
  return { who, status };
}

export { DATE_COLS };
