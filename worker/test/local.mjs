// Local end-to-end check: runs the Worker with `wrangler dev` on a fresh local database, a pretend Sheet
// script (the copy export and calendars), and walks through sign-in, copy, edits, meetings and the helper calls.
// Run: npm run test:local   (nothing here touches Cloudflare, Google or the real Sheet)
import http from 'node:http';
import { spawn } from 'node:child_process';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import assert from 'node:assert/strict';

const PORT = 8798, SHEET_PORT = 8799, KEY = 'crh_local_test_key_0123456789abcdef';
const BASE = `http://127.0.0.1:${PORT}`;
const ADMIN = 'oliver.clubb@sundaytreat.com';
const N = +process.env.CR_CONTACTS || 45;   // CR_CONTACTS=1000 for a full-size copy

/* ---- a pretend Sheet ---- */
const COLS = ['Name', 'Company', 'Job Title', 'Type', 'Tier', 'Prospect status', 'Lead source', 'Owner', 'Client code',
  'Last contacted', 'Reconnect', 'Status', 'Note', 'LinkedIn', 'Email', 'Last email', 'Last email from', 'Last LinkedIn',
  'Testimonial', 'Chases', 'Job history', 'Old group', 'Met by', 'Added', 'Updated', 'Updated by', 'ID'];
const row = (i, extra) => Object.assign(Object.fromEntries(COLS.map(c => [c, ''])), {
  Name: 'Person ' + i, Company: i % 3 ? 'Acme Ltd' : 'Globex', Type: i % 2 ? 'Client' : 'Prospect', Tier: ['A', 'B', 'C'][i % 3],
  Owner: 'gulliver', Email: `person${i}@${i % 3 ? 'acme.com' : 'globex.com'}`, Note: i === 1 ? '=not a formula, "quotes" & ünïcode' : '',
  Added: '2026-11-0' + (1 + i % 9), ID: 'ST-' + String(i).padStart(4, '0')
}, extra || {});
const today = new Date();
const iso = (daysAgo, h) => { const d = new Date(today); d.setUTCDate(d.getUTCDate() - daysAgo); d.setUTCHours(h, 0, 0, 0); return d.toISOString(); };
const SHEET = {
  server: '3.0.0',
  contacts: Array.from({ length: N }, (_, i) => row(i + 1)),
  archive: [row(9090, { Name: 'Old Person' }), row(9091)],
  people: [
    { id: 'gulliver', name: 'Gully', email: 'gulliver.moore@sundaytreat.com', login: true, owner: true, calendar: true, active: true },
    { id: 'kurt', name: 'Kurt', email: 'kurt@sundaytreat.com', login: true, owner: true, calendar: true, active: true },
    { id: 'oli', name: 'Oli', email: ADMIN, login: true, owner: true, calendar: false, active: true },
    { id: 'amy', name: 'Amy', email: '', login: false, owner: true, calendar: false, active: true }
  ],
  log: Array.from({ length: 30 }, (_, i) => ({ When: '2026-12-0' + (1 + i % 9) + ' 10:00', Who: 'Gully', Action: 'Edited', 'Contact ID': 'ST-0001', Contact: 'Person 1', Field: 'Tier', 'Old value': 'B', 'New value': 'A' })),
  marks: [{ Event: 'evt1', Meeting: 'Brief with Acme', Mark: 'project', By: 'Gully', When: '2026-12-10 09:00' }],
  ignore: { emails: ['noreply@x.com'], domains: ['spam.com'] },
  lastSync: '2026-12-17T06:10:00.000Z'
};
const CAL = {
  owner: 'oliver.clubb@sundaytreat.com',
  people: [
    { id: 'gulliver', events: [
      { id: 'evt1', title: 'Brief with Acme', start: iso(2, 10), end: iso(2, 11), allDay: false, declined: false, guests: [
        { email: 'person1@acme.com', name: 'Person 1', no: false }, { email: 'newbie@acme.com', name: 'Newbie, Nora', no: false }, { email: 'kurt@sundaytreat.com', name: 'Kurt', no: false }] },
      { id: 'evt2', title: 'Coffee', start: iso(1, 14), end: iso(1, 15), allDay: false, declined: false, guests: [{ email: 'stranger@fresh.io', name: '', no: false }] }
    ] },
    { id: 'kurt', problem: 'Cannot see Kurt\'s calendar. Ask them to share it with oliver.clubb@sundaytreat.com with "See all event details".' }
  ]
};
let sheetCalls = { export: 0, calendar: 0 };
const sheet = http.createServer((req, res) => {
  let b = ''; req.on('data', c => { b += c; }); req.on('end', () => {
    const j = JSON.parse(b || '{}');
    res.setHeader('Content-Type', 'application/json');
    if (j.key !== KEY) return res.end(JSON.stringify({ ok: false, error: 'AUTH' }));
    sheetCalls[j.action] = (sheetCalls[j.action] || 0) + 1;
    if (j.action === 'export') return res.end(JSON.stringify({ ok: true, data: SHEET }));
    if (j.action === 'calendar') { assert.ok(j.people.every(p => p.name)); return res.end(JSON.stringify({ ok: true, data: CAL })); }
    res.end(JSON.stringify({ ok: false, error: 'Unknown action' }));
  });
}).listen(SHEET_PORT);

/* ---- the Worker ---- */
const persist = mkdtempSync(join(tmpdir(), 'cr-d1-'));
const wr = spawn('npx', ['wrangler', 'dev', '--env', 'next', '--port', String(PORT), '--ip', '127.0.0.1', '--persist-to', persist,
  '--var', `SHEET_URL:http://127.0.0.1:${SHEET_PORT}/exec`, '--var', `DEV_LOGIN_EMAIL:${ADMIN}`, '--var', `HELPER_KEY:${KEY}`,
  '--var', 'HUB_URL:', '--show-interactive-dev-session=false'], { detached: true, stdio: ['ignore', 'pipe', 'pipe'], env: Object.assign({}, process.env, { NO_PROXY: '127.0.0.1,localhost' }) });
let log = ''; wr.stdout.on('data', d => { log += d; }); wr.stderr.on('data', d => { log += d; });
const stop = () => { try { process.kill(-wr.pid, 'SIGTERM'); } catch (e) {} sheet.close(); rmSync(persist, { recursive: true, force: true }); };

async function waitUp() {
  for (let i = 0; i < 120; i++) {
    try { const r = await fetch(BASE + '/api'); if (r.ok) return r.json(); } catch (e) {}
    await new Promise(r => setTimeout(r, 500));
  }
  throw new Error('wrangler dev did not start:\n' + log);
}
const post = async (body, path = '/api', headers = {}) => {
  const r = await fetch(BASE + path, { method: 'POST', headers: Object.assign({ 'Content-Type': 'text/plain' }, headers), body: JSON.stringify(body) });
  return r.json();
};

let passed = 0;
const step = async (name, fn) => { await fn(); passed++; console.log('ok  ' + name); };

try {
  const ping = await waitUp();
  await step('ping', async () => { assert.equal(ping.version, '3.1.0'); assert.equal(ping.dev_login, true); assert.equal(ping.st_hub, 'off'); });

  let token, me;
  await step('first admin can sign in to an empty database', async () => {
    const r = await post({ action: 'google', credential: 'dev', remember: true });
    assert.ok(r.ok, JSON.stringify(r)); token = r.data.token; me = r.data.me;
    assert.equal(me.id, 'oliver');
  });
  await step('someone else cannot sign in', async () => {
    const r = await post({ action: 'google', credential: 'dev:someone@sundaytreat.com' });
    assert.equal(r.ok, false);
  });
  await step('bad token is AUTH', async () => {
    const r = await post({ action: 'bootstrap', token: 'f'.repeat(64) });
    assert.equal(r.error, 'AUTH');
  });

  await step('copy from the Sheet: counts and fields match', async () => {
    const r = await post({ action: 'adminCopy', token });
    assert.ok(r.ok, JSON.stringify(r));
    assert.deepEqual(r.data.sheet, { contacts: N, archive: 2, log: 30, people: 4, marks: 1 });
    assert.deepEqual(r.data.cf, r.data.sheet);
    assert.equal(r.data.mismatched_count, 0);
    assert.equal(r.data.fields_checked, N + 2);
  });
  await step('copier stays signed in under the Sheet ID', async () => {
    const r = await post({ action: 'bootstrap', token });
    assert.ok(r.ok, JSON.stringify(r)); assert.equal(r.data.me.id, 'oli'); assert.equal(r.data.admin, true);
    assert.equal(r.data.contacts.length, N); assert.equal(r.data.archive.length, 2);
    assert.equal(r.data.contacts[0].Note, '=not a formula, "quotes" & ünïcode');
    assert.equal(r.data.lastSync, '2026-12-17T06:10:00.000Z');
  });

  let v0;
  await step('edit, spoke today, bulk, archive, restore, add', async () => {
    let r = await post({ action: 'update', token, id: 'ST-0002', fields: { Tier: 'A', Note: 'Hello' } });
    assert.ok(r.ok, JSON.stringify(r)); v0 = r.v;
    r = await post({ action: 'touch', token, id: 'ST-0002' }); assert.ok(r.ok);
    r = await post({ action: 'bulk', token, ids: ['ST-0003', 'ST-0004'], fields: { Owner: 'kurt' } }); assert.ok(r.ok, JSON.stringify(r));
    r = await post({ action: 'archive', token, id: 'ST-0005' }); assert.ok(r.ok, JSON.stringify(r));
    r = await post({ action: 'restore', token, id: 'ST-9090' }); assert.ok(r.ok, JSON.stringify(r));
    r = await post({ action: 'add', token, rows: [{ Name: 'Brand New', Company: 'Initech', Email: 'bn@initech.com', Type: 'Prospect', Tier: 'B' }] });
    assert.ok(r.ok, JSON.stringify(r));
    const b = (await post({ action: 'bootstrap', token })).data;
    const c2 = b.contacts.find(c => c.ID === 'ST-0002');
    assert.equal(c2.Tier, 'A'); assert.equal(c2.Note, 'Hello'); assert.ok(c2['Last contacted']); assert.equal(c2['Updated by'], 'oli');
    assert.equal(b.contacts.find(c => c.ID === 'ST-0003').Owner, 'kurt');
    assert.ok(b.archive.find(c => c.ID === 'ST-0005')); assert.ok(b.contacts.find(c => c.ID === 'ST-9090'));
    const nu = b.contacts.find(c => c.Name === 'Brand New'); assert.match(nu.ID, /^ST-\d+$/); assert.notEqual(nu.ID, 'ST-0001');
    assert.ok((await post({ action: 'version', token })).v > v0);
  });
  await step('log has the changes', async () => {
    const r = await post({ action: 'log', token });
    assert.ok(r.ok); assert.ok(r.data.rows.length > 30); assert.equal(r.data.rows[0].Who, 'Oli');
  });

  await step('To sort from the calendars', async () => {
    const r = await post({ action: 'meetings', token, scope: 'all' });
    assert.ok(r.ok, JSON.stringify(r));
    const emails = r.data.list.map(x => x.email).sort();
    assert.deepEqual(emails, ['newbie@acme.com', 'stranger@fresh.io']);
    assert.equal(r.data.list.find(x => x.email === 'newbie@acme.com').name, 'Nora Newbie');
    assert.ok(r.data.problems.some(p => /Kurt/.test(p)));
    assert.match(r.data.checked, /Calendars checked at/);
  });
  await step('calendars are kept for 10 minutes, Check now reads again', async () => {
    const before = sheetCalls.calendar;
    await post({ action: 'week', token }); assert.equal(sheetCalls.calendar, before);
    const r = await post({ action: 'week', token, fresh: true }); assert.ok(r.ok, JSON.stringify(r)); assert.equal(sheetCalls.calendar, before + 1);
    const ev = r.data.events.find(e => e.id === 'evt1');
    if (ev) { assert.equal(ev.mark, 'project'); }
  });
  await step('ignore and mark', async () => {
    let r = await post({ action: 'ignore', token, kind: 'domain', value: 'fresh.io' }); assert.ok(r.ok, JSON.stringify(r));
    r = await post({ action: 'meetings', token, scope: 'all' }); assert.ok(!r.data.list.some(x => x.email === 'stranger@fresh.io'));
    r = await post({ action: 'mark', token, event: 'evt2', mark: 'lead', title: 'Coffee' }); assert.ok(r.ok, JSON.stringify(r));
  });

  await step('LinkedIn: everyone I met, ticked off per person', async () => {
    let r = await post({ action: 'linkedin', token }); assert.ok(r.ok); assert.match(r.data.problems[0], /calendar is not switched on/);   // Oli has no calendar
    const gully = (await post({ action: 'google', credential: 'dev:gulliver.moore@sundaytreat.com' })).data.token;
    const list = async () => (await post({ action: 'linkedin', token: gully })).data.list;
    let l = await list();
    assert.deepEqual(l.map(x => x.name).sort(), ['Nora Newbie', 'Person 1']);   // fresh.io is ignored, Kurt is ours
    const nora = l.find(x => x.name === 'Nora Newbie'), p1 = l.find(x => x.name === 'Person 1');
    assert.equal(p1.id, 'ST-0001'); assert.equal(nora.id, ''); assert.equal(nora.mark, '');
    r = await post({ action: 'linkedinMark', token: gully, email: nora.email, name: nora.name, status: 'sent' }); assert.ok(r.ok, JSON.stringify(r));
    r = await post({ action: 'linkedinMark', token: gully, id: p1.id, email: p1.email, status: 'nonsense' }); assert.equal(r.ok, false);
    await post({ action: 'add', token: gully, rows: [{ Name: 'Nora Newbie', Company: 'Acme Ltd', Email: nora.email, Type: 'Client' }] });
    let n = (await list()).find(x => x.name === 'Nora Newbie');
    assert.match(n.id, /^ST-/); assert.equal(n.mark, 'sent');   // the tick survives being added to the radar
    await post({ action: 'linkedinMark', token: gully, id: n.id, email: n.email, status: '' });
    n = (await list()).find(x => x.name === 'Nora Newbie'); assert.equal(n.mark, '');
    await post({ action: 'archive', token: gully, id: n.id });
  });

  await step('the Sheet\'s script: helper with the key only', async () => {
    let r = await post({ action: 'gmailList' }, '/api/helper', { Authorization: 'Bearer wrong' }); assert.equal(r.error, 'AUTH');
    r = await post({ action: 'gmailList' }, '/api/helper', { Authorization: 'Bearer ' + KEY }); assert.ok(r.ok);
    assert.ok(r.data.contacts.length > 10 && r.data.contacts.every(c => c.email));
    r = await post({ action: 'gmailSave', results: [{ id: 'ST-0001', last: '2026-12-16', from: 'them', chases: 0 }], done: true }, '/api/helper', { Authorization: 'Bearer ' + KEY });
    assert.equal(r.data.saved, 1);
    const b = (await post({ action: 'bootstrap', token })).data;
    assert.equal(b.contacts.find(c => c.ID === 'ST-0001')['Last email'], '2026-12-16');
    r = await post({ action: 'backup' }, '/api/helper', { Authorization: 'Bearer ' + KEY });
    assert.ok(r.ok); assert.equal(r.data.contacts.length, N + 1); assert.equal(r.data.people.length, 4);
  });

  await step('People: add Amy as a login, refuse a non-ST email', async () => {
    let r = await post({ action: 'adminPersonSave', token, person: { id: 'amy', name: 'Amy', email: 'amy@gmail.com', login: true } });
    assert.equal(r.ok, false);
    r = await post({ action: 'adminPersonSave', token, person: { id: 'amy', name: 'Amy', email: 'amy@sundaytreat.com', login: true, owner: true, active: true } });
    assert.ok(r.ok, JSON.stringify(r));
    r = await post({ action: 'google', credential: 'dev:amy@sundaytreat.com' }); assert.ok(r.ok, JSON.stringify(r));
    const amy = r.data.token;
    r = await post({ action: 'adminStatus', token: amy }); assert.equal(r.ok, false); assert.match(r.error, /admin/);
    r = await post({ action: 'bootstrap', token: amy }); assert.equal(r.data.admin, false);
  });

  await step('make live switches the copy tool off', async () => {
    let r = await post({ action: 'adminGoLive', token, confirm: 'nope' }); assert.equal(r.ok, false);
    r = await post({ action: 'adminGoLive', token, confirm: 'CLIENT RADAR IS LIVE' }); assert.ok(r.ok, JSON.stringify(r));
    r = await post({ action: 'adminCopy', token }); assert.equal(r.ok, false); assert.match(r.error, /live/);
    const p = await (await fetch(BASE + '/api')).json(); assert.equal(p.live, true);
  });

  await step('pages are served', async () => {
    const a = await fetch(BASE + '/'); assert.equal(a.status, 200); const t = await a.text();
    assert.match(t, /API_URL = '\/api'/); assert.match(t, /APP_VERSION = '3\.1\.0'/);
    const b = await fetch(BASE + '/admin.html'); assert.equal(b.status, 200);
  });

  console.log(`\n${passed} checks passed.`);
  stop(); setTimeout(() => process.exit(0), 1500);
} catch (e) {
  console.error('\nFAILED after ' + passed + ' checks: ' + (e && e.stack || e));
  console.error('\n--- wrangler log (end) ---\n' + log.slice(-4000));
  stop(); setTimeout(() => process.exit(1), 1500);
}
