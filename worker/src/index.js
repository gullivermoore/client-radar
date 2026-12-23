// Client Radar 3.0 on Cloudflare. The page talks to this exactly as it talked to the Sheet's script:
// it POSTs { action, token, cv, ... } to /api and reads { ok, data, v }. The answers now come from the database.
import { SERVER_VERSION, CONTACTS, ARCHIVE, LONG_SESSION_DAYS, SHORT_SESSION_DAYS, GENERIC_ERROR } from './consts.js';
import { ensureSchema, getMeta, dataVersion, randomHex, sha256, safeEq, nowLondon, today } from './db.js';
import { verifyGoogleToken } from './google.js';
import { hubAllows, hubOn, REFUSED } from './hub.js';
import { helperKey } from './sheet.js';
import {
  PlainError, readPeople, publicPerson, bootstrap, update, addRows, bulk, move, setIgnore, setMark, setLinkedin
} from './radar.js';
import { meetings, week, linkedin } from './meetings.js';
import { adminStatus, adminCopy, adminPeople, adminPersonSave, adminConnectSheet, adminGoLive, exportAll, gmailList, gmailSave } from './admin.js';

const envName = env => String(env.ENV || 'live').toLowerCase();
const json = (out, status = 200) => new Response(JSON.stringify(out), {
  status, headers: { 'Content-Type': 'application/json; charset=utf-8', 'Cache-Control': 'no-store', 'X-Content-Type-Options': 'nosniff' }
});
const admins = env => String(env.SUPER_ADMINS || '').toLowerCase().split(',').map(s => s.trim()).filter(Boolean);
export const isAdmin = (env, me) => !!(me && me.email && admins(env).includes(me.email));

function publicMsg(env, err, me) {
  const m = String((err && err.message) || err);
  if (err instanceof PlainError) return m;
  console.error('Client Radar: ' + m + (err && err.stack ? '\n' + err.stack : ''));
  return isAdmin(env, me) ? m : GENERIC_ERROR;
}

async function ping(env) {
  const t = Date.now();
  await env.DB.prepare(`SELECT 1`).first();
  return {
    ok: true, app: 'Client Radar', version: SERVER_VERSION, env: envName(env), db_ms: Date.now() - t,
    google_client_id: String(env.GOOGLE_CLIENT_ID || ''), google_domain: String(env.ALLOWED_DOMAIN || ''),
    live: !!(await getMeta(env, 'live_at', '')), copied_at: await getMeta(env, 'copied_at', ''),
    st_hub: (await hubOn(env)) ? String(env.HUB_URL) : 'off',
    dev_login: !!env.DEV_LOGIN_EMAIL
  };
}

/* ---- sign-in ---- */
async function newSession(env, p, remember) {
  const token = randomHex(32);
  const days = remember ? LONG_SESSION_DAYS : SHORT_SESSION_DAYS;
  await env.DB.batch([
    env.DB.prepare(`INSERT INTO sessions (hash, person, expires) VALUES (?1, ?2, ?3)`).bind(await sha256(token), p.id, Date.now() + days * 864e5),
    env.DB.prepare(`UPDATE people SET last_sign_in = ?2 WHERE id = ?1`).bind(p.id, nowLondon()),
    env.DB.prepare(`DELETE FROM sessions WHERE expires < ?1`).bind(Date.now())
  ]);
  return { ok: true, data: { token, me: publicPerson(p) } };
}

async function googleLogin(env, body) {
  let who;
  const cred = String(body.credential || '');
  if (env.DEV_LOGIN_EMAIL && /^dev(:|$)/.test(cred)) who = { email: (cred.slice(4) || env.DEV_LOGIN_EMAIL).toLowerCase() };
  else {
    try { who = await verifyGoogleToken(cred, { clientId: env.GOOGLE_CLIENT_ID, domain: env.ALLOWED_DOMAIN }); }
    catch (e) { return { ok: false, error: String(e.message || e).replace('Arcturus', 'Client Radar') }; }
  }
  let p = (await readPeople(env)).find(x => x.email && x.email === who.email);
  // A new, empty database: let a super admin in, so they can copy the Sheet across (which brings the real People).
  if (!p && isAdmin(env, who) && !(await env.DB.prepare(`SELECT 1 FROM people LIMIT 1`).first())) {
    const first = who.email.split('@')[0].split('.')[0].replace(/[^a-z0-9_-]/g, '') || 'admin';
    await env.DB.prepare(`INSERT INTO people (id, name, email, login, owner, calendar, active, pos) VALUES (?1, ?2, ?3, 1, 1, 0, 1, 1)`)
      .bind(first, first[0].toUpperCase() + first.slice(1), who.email).run();
    p = (await readPeople(env)).find(x => x.email === who.email);
  }
  if (!p || !p.login || !p.active) return { ok: false, error: 'There is no Client Radar login for ' + who.email + '. Ask Gully or Oli to add you in Admin > People.' };
  const hub = await hubAllows(env, p.email, { force: true });
  if (!hub.ok) return { ok: false, error: REFUSED };
  return newSession(env, p, !!body.remember);
}

async function personFromToken(env, token) {
  if (!/^[a-f0-9]{64}$/.test(String(token || ''))) return null;
  const s = await env.DB.prepare(`SELECT person, expires FROM sessions WHERE hash = ?1`).bind(await sha256(token)).first();
  if (!s) return null;
  if (s.expires < Date.now()) { await env.DB.prepare(`DELETE FROM sessions WHERE hash = ?1`).bind(await sha256(token)).run(); return null; }
  const p = (await readPeople(env)).find(x => x.id === s.person);
  if (!p || !p.login || !p.active) return null;
  const hub = await hubAllows(env, p.email);
  if (!hub.ok) { await env.DB.prepare(`DELETE FROM sessions WHERE person = ?1`).bind(p.id).run(); return null; }
  return p;
}

async function api(env, body) {
  const a = String(body.action || '');
  if (a === 'ping') return { ok: true, data: { server: SERVER_VERSION, google: true } };
  if (a === 'login') return { ok: false, error: 'Client Radar uses Sign in with Google only. Refresh the page.' };
  if (a === 'google') return googleLogin(env, body);

  const me = await personFromToken(env, body.token);
  if (!me) return { ok: false, error: 'AUTH' };
  try {
    let data;
    switch (a) {
      case 'bootstrap': data = Object.assign(await bootstrap(env, me), { admin: isAdmin(env, me) }); break;
      case 'version': data = {}; break;
      case 'meetings': data = await meetings(env, me, body.scope === 'all', !!body.fresh); break;
      case 'week': data = await week(env, !!body.fresh); break;
      case 'linkedin': data = await linkedin(env, me, !!body.fresh); break;
      case 'linkedinMark': data = await setLinkedin(env, me, body); break;
      case 'logout': await env.DB.prepare(`DELETE FROM sessions WHERE hash = ?1`).bind(await sha256(body.token)).run(); data = {}; break;
      case 'update': data = await update(env, body.id, body.fields || {}, me, 'Edited'); break;
      case 'touch': data = await update(env, body.id, { 'Last contacted': today() }, me, 'Spoke today'); break;
      case 'add': data = await addRows(env, body.rows || [], me); break;
      case 'bulk': data = await bulk(env, body.ids || [], body.fields || {}, me); break;
      case 'archive': data = await move(env, body.id, CONTACTS, ARCHIVE, me, 'Archived'); break;
      case 'restore': data = await move(env, body.id, ARCHIVE, CONTACTS, me, 'Restored'); break;
      case 'ignore': data = await setIgnore(env, body.kind, body.value, true); break;
      case 'unignore': data = await setIgnore(env, body.kind, body.value, false); break;
      case 'mark': data = await setMark(env, body.event, body.mark, body.title, me); break;
      case 'passcode': throw new PlainError('Passcodes are switched off. Client Radar uses Sign in with Google only.');
      case 'log': data = { rows: (await env.DB.prepare(`SELECT at AS "When", who AS "Who", action AS "Action", contact_id AS "Contact ID", contact AS "Contact", field AS "Field", old AS "Old value", new AS "New value" FROM log ORDER BY seq DESC LIMIT 500`).all()).results }; break;
      default:
        if (a.indexOf('admin') === 0) {
          if (!isAdmin(env, me)) throw new PlainError('Only an admin can do that.');
          switch (a) {
            case 'adminStatus': data = await adminStatus(env, me); break;
            case 'adminCopy': data = await adminCopy(env, me); break;
            case 'adminPeople': data = await adminPeople(env); break;
            case 'adminPersonSave': data = await adminPersonSave(env, body.person || {}); break;
            case 'adminConnectSheet': data = await adminConnectSheet(env); break;
            case 'adminGoLive': data = await adminGoLive(env, me, body.confirm); break;
            default: throw new PlainError('Unknown action: ' + a);
          }
          break;
        }
        throw new PlainError('Unknown action: ' + a);
    }
    return { ok: true, data, v: await dataVersion(env) };
  } catch (err) {
    return { ok: false, error: publicMsg(env, err, me) };
  }
}

/* ---- the Sheet's script calling back: POST /api/helper, Authorization: Bearer <HELPER_KEY> ---- */
async function helper(env, request) {
  const key = await helperKey(env);
  const got = String(request.headers.get('Authorization') || '').replace(/^Bearer\s+/i, '');
  if (!key || !got || !safeEq(await sha256(got), await sha256(key))) return json({ ok: false, error: 'AUTH' }, 403);
  let body;
  try { body = JSON.parse(await request.text()); } catch (e) { return json({ ok: false, error: 'Bad request' }, 400); }
  try {
    switch (String(body.action || '')) {
      case 'backup': return json({ ok: true, data: await exportAll(env) });
      case 'gmailList': return json({ ok: true, data: await gmailList(env) });
      case 'gmailSave': return json({ ok: true, data: await gmailSave(env, body.results || [], !!body.done) });
      default: return json({ ok: false, error: 'Unknown action' }, 400);
    }
  } catch (err) {
    console.error('helper: ' + (err && err.stack || err));
    return json({ ok: false, error: String(err && err.message || err) }, 500);
  }
}

export default {
  async fetch(request, env) {
    const url = new URL(request.url);
    if (url.pathname === '/api' || url.pathname.startsWith('/api/')) {
      try {
        await ensureSchema(env);
        if (url.pathname === '/api' && request.method === 'GET') return json(await ping(env));
        if (url.pathname === '/api/helper' && request.method === 'POST') return await helper(env, request);
        if (url.pathname === '/api' && request.method === 'POST') {
          let body;
          try { body = JSON.parse(await request.text()); } catch (e) { return json({ ok: false, error: 'Bad request' }, 400); }
          if (!body || typeof body !== 'object') return json({ ok: false, error: 'Bad request' }, 400);
          return json(await api(env, body));
        }
        return json({ ok: false, error: 'Not found' }, 404);
      } catch (err) {
        return json({ ok: false, error: publicMsg(env, err, null) }, 500);
      }
    }
    return env.ASSETS.fetch(request);
  }
};
