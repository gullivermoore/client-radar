/**
 * Client Radar 3.0.0: Apps Script for Sunday Treat.
 *
 * 3.0.0: Client Radar moves to Cloudflare (a Worker and its own database at clientradar.sundaytreat.com).
 *  This script stays, as a helper for what only Google can do, and keeps everything below working
 *  until the switch-over evening:
 *  - action 'export' (with the key): the whole Sheet as data, for the copy tool in Client Radar's Admin page.
 *  - action 'calendar' (with the key): raw calendar events for To sort and Recent Meetings. Read only.
 *  - clientRadarHasMoved() (run once on the evening): the Sheet's page stops working and says where to go.
 *    After that the daily Gmail check and the nightly backup work against Cloudflare, not the Sheet.
 *    clientRadarMovedUndo() turns it back.
 *  - The key: Script Property HELPER_KEY, made in Client Radar > Admin > Connect the Sheet.
 *    WORKER_URL (Script Property) overrides the address of Client Radar, if ever needed.
 *  - Keeps 2.5.0's ST Hub check (HUB_URL, HUB_KEY) for the Sheet's page until the move. On Cloudflare the
 *    Worker does the check: paste the same Client Radar key in Admin > ST Hub check.
 *
 * 2.4.0 and before:
 * Attached to the "Client Radar" Google Sheet.
 *
 * What it does:
 *  - Signs people in with their own name and passcode (People tab). Passcodes are stored
 *    scrambled in Script Properties, never in the sheet.
 *  - 2.5.0: ST Hub decides who may use Client Radar, once Script Properties HUB_URL and HUB_KEY are set (hubAllows_).
 *  - 2.4.0: passcodes switched off (PASSCODES_OFF), Google sign-in only.
 *  - 2.3.0: or with Google. A verified @sundaytreat.com Google account signs in as the People row
 *    with the same Email (Login = Yes, not inactive). Google checks the token; nothing new is stored.
 *  - Reads and writes the Contacts and Archive tabs for the web page (doPost).
 *    Only the fields that changed are written, so two people can never overwrite each other.
 *  - Writes every change to the Log tab: when, who, what, old value and new value.
 *  - Reads the company list (client codes) from BOARD's Project Code Generator sheet. Read only.
 *  - To sort: reads the calendars of everyone with Calendar = Yes in the People tab. Read only.
 *  - Recent Meetings: last week, this week and next week from the same calendars, each meeting matched
 *    against the radar. The only thing it writes is the Meeting marks tab (New project, New prospect, Not a lead).
 *  - Daily Gmail sync for A and B tier contacts (the script owner's inbox only).
 *  - Nightly backup copy of the sheet into a Drive folder, keeping the last 30.
 *  - Never sends email.
 *
 * Moving from 1.x: paste this whole file, Save, then run upgradeToV2() once. See the handover doc.
 */

var VERSION = '3.0.0';
var CONTACTS = 'Contacts';
var OLD_CONTACTS = 'Clients';   // the 1.x name of the Contacts tab
var ARCHIVE = 'Archive';
var PEOPLE = 'People';
var LOG = 'Log';
var MARKS = 'Meeting marks';
var TZ = 'Europe/London';
var BACKUP_FOLDER_NAME = 'Client Radar backups';
var BACKUPS_TO_KEEP = 30;
var DATE_COLS = ['Last contacted', 'Last email', 'Last LinkedIn', 'Added'];
var GMAIL_YEARS = 3;          // how far back the Gmail sync looks
var GMAIL_MAX_THREADS = 40;   // per contact
var RUN_LIMIT_MS = 5 * 60 * 1000; // Apps Script stops at 6 minutes
var OWN_DOMAINS = ['sundaytreat.com'];
var MEETING_DAYS = 14;        // how far back "To sort" looks
var MAX_GUESTS_PER_EVENT = 15; // bigger events (webinars, parties) are skipped
var FREE_MAIL = ['gmail.com', 'googlemail.com', 'hotmail.com', 'hotmail.co.uk', 'outlook.com', 'live.com', 'yahoo.com', 'yahoo.co.uk', 'icloud.com', 'me.com', 'aol.com', 'btinternet.com', 'proton.me', 'protonmail.com'];
var CODE_SHEET_ID = '1HUmi5xJO3sFPkiaPvR7QWMH54rE_ztv7-9qnIf1qmWc'; // BOARD's Project Code Generator sheet (read only)
var CODE_TAB = 'Codes';
var MIN_PASS = 12;
var WORKER_URL = 'https://clientradar.sundaytreat.com'; // 3.0.0: Client Radar on Cloudflare
var MOVED_MSG = 'Client Radar has moved to https://clientradar.sundaytreat.com. Reload the page to carry on.';
var PASSCODES_OFF = true;   // 2.4.0: Google only. Set to false to bring passcode sign-in back.
var LONG_SESSION_DAYS = 30;   // "Remember me"
var SHORT_SESSION_DAYS = 1;
var GOOGLE_CLIENT_ID = '584538183992-lugrecsfirnhmcus1756vm059rnsmt2q.apps.googleusercontent.com'; // public: the "ST Hub" OAuth client (Google Cloud project st-hub-516518)
var GOOGLE_DOMAIN = 'sundaytreat.com';

/* Every column the Contacts and Archive tabs should have. Order only matters for new sheets: the code finds columns by name. */
var CONTACT_COLS = ['Name', 'Company', 'Job Title', 'Type', 'Tier', 'Prospect status', 'Lead source', 'Owner', 'Client code',
  'Last contacted', 'Reconnect', 'Status', 'Note', 'LinkedIn', 'Email', 'Last email', 'Last email from', 'Last LinkedIn',
  'Testimonial', 'Chases', 'Job history', 'Old group', 'Met by', 'Added', 'Updated', 'Updated by', 'ID'];
var PEOPLE_COLS = ['ID', 'Name', 'Email', 'Login', 'Owner', 'Calendar', 'Active', 'New passcode'];
var LOG_COLS = ['When', 'Who', 'Action', 'Contact ID', 'Contact', 'Field', 'Old value', 'New value'];
var MARK_COLS = ['Event', 'Meeting', 'Mark', 'By', 'When'];
var MARKS_ALLOWED = ['project', 'lead', 'notlead'];
/* Words in a client meeting's title that suggest new work. A mark on the page always wins. */
var PROJECT_WORDS = /\b(brief|briefs|briefing|pitch|proposal|rfp|tender|kick ?off|scoping|new project|quote|estimate|concept)\b/i;
var LP_WORDS = /leads\s*(&|and)\s*proposals/i;

/* The fixed lists. The page takes these from here, so they only ever change in this file. */
var TYPES = ['Prospect', 'Client'];
var PROSPECT_STATUS = ['Meeting booked', 'Hot', 'Warm', 'Cold'];
var TIERS = ['A', 'B', 'C'];
var LEAD_SOURCES = ['Repeat client', 'SoPro', 'SEO', 'Organic referral', 'Requested referral', 'Client move', 'Networking', 'Partnerships', 'New business agency', 'Apollo.io', 'Procurement'];
var RECONNECT = ['Leave For Now', 'Reconnected', 'Positive Reply'];
var STATUS = ['Chasing', 'Responding', 'Ghosted'];
var TESTI = ['To ask', 'Asked', 'Received', 'Not suitable'];

/* Fields the page is allowed to change. Everything else is worked out here. */
var EDITABLE = ['Name', 'Company', 'Job Title', 'Type', 'Tier', 'Prospect status', 'Lead source', 'Owner', 'Client code',
  'Last contacted', 'Reconnect', 'Status', 'Note', 'LinkedIn', 'Email', 'Testimonial'];
var BULK_FIELDS = ['Type', 'Tier', 'Prospect status', 'Owner', 'Lead source'];

/* ---------------- One-off setup ---------------- */

/** Creates the backup folder and the two daily triggers. upgradeToV2 runs this for you. */
function setup() {
  backupFolder_();
  ScriptApp.getProjectTriggers().forEach(function (t) {
    var f = t.getHandlerFunction();
    if (f === 'dailyGmailSync' || f === 'nightlyBackup' || f === 'continueGmailSync') ScriptApp.deleteTrigger(t);
  });
  ScriptApp.newTrigger('nightlyBackup').timeBased().atHour(2).everyDays(1).inTimezone(TZ).create();
  ScriptApp.newTrigger('dailyGmailSync').timeBased().atHour(6).everyDays(1).inTimezone(TZ).create();
  ensureIds_();
  Logger.log('Setup done.');
}

/**
 * Run once when moving from 1.x to 2.0. Safe to run again: it only adds what is missing.
 * 1. Saves a backup copy first.
 * 2. Renames the Clients tab to Contacts, renames Group to Old group, adds the new columns to Contacts and Archive.
 * 3. Adds the People and Log tabs.
 * 4. Changes Owner names (Gulliver Moore) into person IDs (gulliver).
 * 5. Removes the old shared token, so only personal sign-ins work.
 */
function upgradeToV2() {
  var ss = SpreadsheetApp.getActive();
  nightlyBackup();

  var old = ss.getSheetByName(OLD_CONTACTS);
  if (old && !ss.getSheetByName(CONTACTS)) old.setName(CONTACTS);
  [CONTACTS, ARCHIVE].forEach(function (name) {
    var sh = ss.getSheetByName(name) || ss.insertSheet(name);
    var h = sh.getLastColumn() ? headers_(sh) : [];
    while (h.length && !h[h.length - 1]) h.pop();
    var g = h.indexOf('Group');
    if (g >= 0 && h.indexOf('Old group') < 0) { sh.getRange(1, g + 1).setValue('Old group'); h[g] = 'Old group'; }
    var add = CONTACT_COLS.filter(function (c) { return h.indexOf(c) < 0; });
    if (add.length) {
      if (sh.getMaxColumns() < h.length + add.length) sh.insertColumnsAfter(sh.getMaxColumns(), h.length + add.length - sh.getMaxColumns());
      sh.getRange(1, h.length + 1, 1, add.length).setValues([add]);
    }
    sh.setFrozenRows(1);
  });

  if (!ss.getSheetByName(PEOPLE)) {
    var ppl = ss.insertSheet(PEOPLE);
    ppl.getRange(1, 1, 1, PEOPLE_COLS.length).setValues([PEOPLE_COLS]);
    ppl.getRange(2, 1, 4, PEOPLE_COLS.length).setValues([
      ['gulliver', 'Gulliver Moore', 'gulliver.moore@sundaytreat.com', 'Yes', 'Yes', 'Yes', 'Yes', ''],
      ['kurt', 'Kurt Cavadias', 'kurt.cavadias@sundaytreat.com', 'Yes', 'Yes', 'Yes', 'Yes', ''],
      ['oli', 'Oliver Clubb', 'oliver.clubb@sundaytreat.com', 'Yes', 'No', 'No', 'Yes', ''],
      ['amy', 'Amy Scott', 'amy.scott@sundaytreat.com', 'No', 'No', 'No', 'Yes', '']
    ]);
    ppl.setFrozenRows(1);
  }
  if (!ss.getSheetByName(LOG)) {
    var lg = ss.insertSheet(LOG);
    lg.getRange(1, 1, 1, LOG_COLS.length).setValues([LOG_COLS]);
    lg.setFrozenRows(1);
  }

  var people = readPeople_();
  var moved = 0;
  [CONTACTS, ARCHIVE].forEach(function (name) {
    var sh = sheet_(name), h = headers_(sh), c = h.indexOf('Owner'), n = sh.getLastRow() - 1;
    if (c < 0 || n < 1) return;
    var rng = sh.getRange(2, c + 1, n, 1), vals = rng.getValues(), changed = false;
    vals.forEach(function (v) {
      var p = personByName_(people, v[0]);
      if (p && v[0] !== p.id) { v[0] = p.id; changed = true; moved++; }
    });
    if (changed) rng.setValues(vals);
  });

  PropertiesService.getScriptProperties().deleteProperty('TOKEN');
  setup();
  bump_();
  Logger.log('Upgrade to 2.0 done. ' + moved + ' owners changed to person IDs.\n\nNext: open the People tab, type a passcode (12 or more characters) in the New passcode column for each person, then deploy a new version.');
}

/** Run this once from the editor to grant calendar and code sheet access, then redeploy. */
function authorize() {
  CalendarApp.getDefaultCalendar().getName();
  SpreadsheetApp.openById(CODE_SHEET_ID).getName();
  UrlFetchApp.fetch('https://oauth2.googleapis.com/tokeninfo?id_token=x', { muteHttpExceptions: true }); // Google sign-in check (2.3.0)
  Logger.log('Access granted. Now go to Deploy > Manage deployments > pencil > New version > Deploy.');
}

/* ---------------- Web app ---------------- */

function doGet() {
  return ContentService.createTextOutput('Client Radar ' + VERSION + ' is running.');
}

function doPost(e) {
  var out;
  try {
    var req = JSON.parse((e && e.postData && e.postData.contents) || '{}');
    out = route_(req);
  } catch (err) {
    out = { ok: false, error: String(err && err.message || err) };
  }
  return ContentService.createTextOutput(JSON.stringify(out)).setMimeType(ContentService.MimeType.JSON);
}

function route_(req) {
  var a = String(req.action || '');
  if (a === 'ping') return { ok: true, data: { server: VERSION, google: true, moved: movedOn_() } };
  if (a === 'export' || a === 'calendar') return helper_(a, req);
  if (movedOn_()) return { ok: false, error: MOVED_MSG };
  if (a === 'login') return login_(req);
  if (a === 'google') return googleLogin_(req);
  var me = session_(req.token);
  if (!me) { Utilities.sleep(300); return { ok: false, error: 'AUTH' }; }
  var data = handle_(a, req, me);
  return { ok: true, data: data, v: dataVersion_() };
}

function handle_(a, req, me) {
  if (a === 'bootstrap') return bootstrap_(me);
  if (a === 'version') return { v: dataVersion_() };
  if (a === 'meetings') return meetings_(me, req.scope === 'all');
  if (a === 'week') return weekMeetings_();
  if (a === 'logout') { PropertiesService.getScriptProperties().deleteProperty('S_' + req.token); return {}; }
  var lock = LockService.getScriptLock();
  if (!lock.tryLock(20000)) throw new Error('BUSY: Someone else is saving right now.');
  try {
    var out;
    if (a === 'update') out = update_(req.id, req.fields || {}, me, 'Edited');
    else if (a === 'touch') out = update_(req.id, { 'Last contacted': today_() }, me, 'Spoke today');
    else if (a === 'add') out = addRows_(req.rows || [], me);
    else if (a === 'bulk') out = bulk_(req.ids || [], req.fields || {}, me);
    else if (a === 'archive') out = move_(req.id, CONTACTS, ARCHIVE, me, 'Archived');
    else if (a === 'restore') out = move_(req.id, ARCHIVE, CONTACTS, me, 'Restored');
    else if (a === 'ignore') out = setIgnore_(req.kind, req.value, true);
    else if (a === 'unignore') out = setIgnore_(req.kind, req.value, false);
    else if (a === 'passcode') { if (PASSCODES_OFF) throw new Error('Passcodes are switched off. Client Radar uses Sign in with Google only.'); out = changePass_(me, req.current, req.next, req.token); }
    else if (a === 'mark') out = setMark_(req.event, req.mark, req.title, me);
    else throw new Error('Unknown action: ' + a);
    if (a !== 'passcode' && a !== 'mark') bump_();
    SpreadsheetApp.flush();
    return out;
  } finally {
    lock.releaseLock();
  }
}

function bootstrap_(me) {
  ensureIds_();
  var props = PropertiesService.getScriptProperties();
  return {
    me: publicPerson_(me),
    people: readPeople_().filter(function (p) { return p.active; }).map(publicPerson_),
    contacts: readTab_(CONTACTS),
    archive: readTab_(ARCHIVE),
    today: today_(),
    lists: { types: TYPES, prospectStatus: PROSPECT_STATUS, tiers: TIERS, leadSources: LEAD_SOURCES, reconnect: RECONNECT, status: STATUS, testimonial: TESTI },
    codes: codes_(),
    lastSync: props.getProperty('LAST_SYNC') || '',
    server: VERSION
  };
}

/* ---------------- Sign in ---------------- */

function yes_(v) { return v === true || /^(yes|y|true|1)$/i.test(String(v).trim()); }
function no_(v) { return v === false || /^(no|n|false|0)$/i.test(String(v).trim()); }

function readPeople_() {
  if (!SpreadsheetApp.getActive().getSheetByName(PEOPLE)) return [];
  return readTab_(PEOPLE).map(function (p) {
    return {
      id: String(p.ID || '').trim().toLowerCase(), name: String(p.Name || '').trim(), email: String(p.Email || '').trim().toLowerCase(),
      login: yes_(p.Login), owner: yes_(p.Owner), calendar: yes_(p.Calendar), active: !no_(p.Active)
    };
  }).filter(function (p) { return /^[a-z0-9_-]{1,40}$/.test(p.id); });
}

function publicPerson_(p) { return { id: p.id, name: p.name, owner: p.owner, login: p.login, calendar: p.calendar }; }

function personByName_(people, v) {
  var n = normName_(v), e = String(v || '').trim().toLowerCase();
  if (!n && !e) return null;
  return people.filter(function (p) { return p.id === e || (p.email && p.email === e) || normName_(p.name) === n; })[0] || null;
}

/** Full name, email, or first name when only one person has it. */
function findLogin_(people, input) {
  var hit = personByName_(people, input);
  if (hit) return hit;
  var first = normName_(input);
  var list = people.filter(function (p) { return normName_(p.name).split(' ')[0] === first; });
  return list.length === 1 ? list[0] : null;
}

function hash_(salt, pass) {
  var h = salt + '|' + pass;
  for (var i = 0; i < 300; i++) {
    h = Utilities.base64Encode(Utilities.computeDigest(Utilities.DigestAlgorithm.SHA_256, h + '|' + salt, Utilities.Charset.UTF_8));
  }
  return h;
}

function setPass_(id, pass) {
  var salt = Utilities.getUuid().replace(/-/g, '');
  PropertiesService.getScriptProperties().setProperty('PASS_' + id, salt + ':' + hash_(salt, pass));
}

function checkPass_(id, pass) {
  var stored = PropertiesService.getScriptProperties().getProperty('PASS_' + id);
  if (!stored || !pass) return false;
  var i = stored.indexOf(':');
  return hash_(stored.slice(0, i), String(pass)) === stored.slice(i + 1);
}

/** Turns anything typed in the People tab's New passcode column into a scrambled passcode, then clears the cell. */
function applyPasscodes_() {
  var sh = SpreadsheetApp.getActive().getSheetByName(PEOPLE);
  if (!sh || sh.getLastRow() < 2) return;
  var h = headers_(sh), ci = h.indexOf('ID'), cp = h.indexOf('New passcode'), n = sh.getLastRow() - 1;
  if (ci < 0 || cp < 0) return;
  var ids = sh.getRange(2, ci + 1, n, 1).getValues(), vals = sh.getRange(2, cp + 1, n, 1).getValues();
  vals.forEach(function (v, i) {
    var pass = v[0] === null || v[0] === undefined ? '' : String(v[0]);
    var id = String(ids[i][0] || '').trim().toLowerCase();
    if (!pass || !id) return;
    var cell = sh.getRange(i + 2, cp + 1);
    cell.setValue('');
    if (pass.length < MIN_PASS) { cell.setNote('That passcode was too short, so it was not saved. Use ' + MIN_PASS + ' or more characters.'); return; }
    setPass_(id, pass);
    endSessions_(id, '');
    cell.setNote('Passcode saved ' + Utilities.formatDate(new Date(), TZ, 'dd/MM/yyyy HH:mm') + '. It is stored scrambled, so it cannot be read back.');
  });
}

function login_(req) {
  /* 2.4.0: Sign in with Google only (Oli, 14 Dec 2026). Old passcode sign-ins are refused. */
  if (PASSCODES_OFF) return { ok: false, error: 'Client Radar now uses Sign in with Google only. Refresh the page.' };
  var name = String(req.name || '').trim(), pass = String(req.pass || '');
  if (!name || !pass) return { ok: false, error: 'Enter your name and passcode.' };
  var cache = CacheService.getScriptCache(), key = 'fail_' + normName_(name).replace(/ /g, '_').slice(0, 60);
  var fails = Number(cache.get(key) || 0);
  if (fails >= 5) return { ok: false, error: 'Too many tries. Wait 15 minutes, then try again.' };
  var lock = LockService.getScriptLock();
  if (lock.tryLock(10000)) { try { applyPasscodes_(); } finally { lock.releaseLock(); } }
  var p = findLogin_(readPeople_(), name);
  if (!p || !p.login || !p.active || !checkPass_(p.id, pass)) {
    cache.put(key, String(fails + 1), 900);
    Utilities.sleep(800);
    return { ok: false, error: 'That name and passcode do not match.' };
  }
  cache.remove(key);
  return newSession_(p, req.remember);
}

function newSession_(p, remember) {
  var token = (Utilities.getUuid() + Utilities.getUuid()).replace(/-/g, '');
  var days = remember ? LONG_SESSION_DAYS : SHORT_SESSION_DAYS;
  var props = PropertiesService.getScriptProperties();
  props.setProperty('S_' + token, JSON.stringify({ id: p.id, exp: Date.now() + days * 864e5 }));
  cleanSessions_();
  return { ok: true, data: { token: token, me: publicPerson_(p) } };
}

/**
 * Google sign-in (2.3.0). The page gets a signed ID token from Google; Google's tokeninfo endpoint checks
 * the signature and expiry. We then check it was made for our client ID, is a verified Sunday Treat
 * account, and matches a People row's Email that has Login = Yes and is not inactive.
 */
function googleLogin_(req) {
  var tok = String(req.credential || '');
  if (!/^[\w-]+\.[\w-]+\.[\w-]+$/.test(tok)) return { ok: false, error: 'That Google sign-in did not work. Please try again.' };
  var res = UrlFetchApp.fetch('https://oauth2.googleapis.com/tokeninfo?id_token=' + encodeURIComponent(tok), { muteHttpExceptions: true });
  if (res.getResponseCode() !== 200) return { ok: false, error: 'That Google sign-in did not work. Please try again.' };
  var c = JSON.parse(res.getContentText());
  var email = String(c.email || '').trim().toLowerCase();
  if (c.aud !== GOOGLE_CLIENT_ID || ['accounts.google.com', 'https://accounts.google.com'].indexOf(c.iss) < 0) return { ok: false, error: 'That Google sign-in did not work. Please try again.' };
  if (!c.exp || Number(c.exp) * 1000 < Date.now() - 60000) return { ok: false, error: 'That Google sign-in has expired. Please try again.' };
  if (String(c.email_verified) !== 'true') return { ok: false, error: 'Your Google account email is not verified.' };
  if (c.hd !== GOOGLE_DOMAIN || email.slice(-GOOGLE_DOMAIN.length - 1) !== '@' + GOOGLE_DOMAIN) return { ok: false, error: 'Google sign-in is for @' + GOOGLE_DOMAIN + ' accounts only.' };
  var p = readPeople_().filter(function (x) { return x.email && x.email === email; })[0];
  if (!p || !p.login || !p.active) return { ok: false, error: 'There is no Client Radar login for ' + email + '. Ask Gully to add your email in the People tab.' };
  if (!hubAllows_(email, true)) return { ok: false, error: HUB_REFUSED };
  return newSession_(p, req.remember);
}

function session_(token) {
  if (!/^[a-f0-9]{64}$/.test(String(token || ''))) return null;
  var props = PropertiesService.getScriptProperties(), raw = props.getProperty('S_' + token);
  if (!raw) return null;
  var s; try { s = JSON.parse(raw); } catch (e) { return null; }
  if (!s || s.exp < Date.now()) { props.deleteProperty('S_' + token); return null; }
  var p = readPeople_().filter(function (x) { return x.id === s.id; })[0];
  if (!(p && p.login && p.active)) return null;
  if (p.email && !hubAllows_(p.email, false)) { props.deleteProperty('S_' + token); return null; }   // 2.5.0
  return p;
}

/**
 * ST Hub (2.5.0). Once Script Properties HUB_URL and HUB_KEY are set, ST Hub decides who may use Client Radar,
 * from the Client Radar switch in ST Hub's People and access. It is asked at every Google sign-in and again
 * every five minutes; a refused person is signed out. The People tab still applies too (Login = Yes, not inactive).
 * If the Hub cannot be reached, the last answer stands, or the person is let in, so an outage never locks anyone out.
 * Without HUB_KEY nothing changes. The key is made in ST Hub: Settings > Connected apps > Client Radar.
 */
var HUB_REFUSED = 'ST Hub has Client Radar switched off for you. If you think that is wrong, speak to Oli or Gully.';
function hubAllows_(email, force) {
  var props = PropertiesService.getScriptProperties();
  var url = props.getProperty('HUB_URL'), key = props.getProperty('HUB_KEY');
  if (!url || !key) return true;
  var e = String(email || '').trim().toLowerCase(), cache = CacheService.getScriptCache();
  var hit = !force && cache.get('HUB_' + e);
  if (hit) return hit === 'yes';
  try {
    var res = UrlFetchApp.fetch(url.replace(/\/+$/, '') + '/api/access/check', {
      method: 'post', contentType: 'application/json', headers: { Authorization: 'Bearer ' + key },
      payload: JSON.stringify({ email: e }), muteHttpExceptions: true });
    var j = JSON.parse(res.getContentText() || '{}');
    if (res.getResponseCode() !== 200 || !j.ok) throw new Error('ST Hub answered ' + res.getResponseCode() + (j.error ? ': ' + j.error : ''));
    var ok = !!j.allowed;
    cache.put('HUB_' + e, ok ? 'yes' : 'no', Math.max(30, Number(j.recheck_s) || 300));
    props.setProperty('HUBLAST_' + e, ok ? 'yes' : 'no');
    return ok;
  } catch (err) {
    console.error('ST Hub check failed, using the last answer: ' + (err && err.message || err));
    var last = props.getProperty('HUBLAST_' + e);
    cache.put('HUB_' + e, last === 'no' ? 'no' : 'yes', 60);
    return last !== 'no';
  }
}

function cleanSessions_() {
  var props = PropertiesService.getScriptProperties(), all = props.getProperties(), now = Date.now();
  Object.keys(all).forEach(function (k) {
    if (k.indexOf('S_') !== 0) return;
    try { if (JSON.parse(all[k]).exp < now) props.deleteProperty(k); } catch (e) { props.deleteProperty(k); }
  });
}

/** Signs a person out everywhere, except the session given (their own, when they change their passcode). */
function endSessions_(id, keepToken) {
  var props = PropertiesService.getScriptProperties(), all = props.getProperties();
  Object.keys(all).forEach(function (k) {
    if (k.indexOf('S_') !== 0 || k === 'S_' + keepToken) return;
    try { if (JSON.parse(all[k]).id === id) props.deleteProperty(k); } catch (e) {}
  });
}

function changePass_(me, current, next, token) {
  if (!checkPass_(me.id, current)) throw new Error('Your current passcode is not right.');
  if (String(next || '').length < MIN_PASS) throw new Error('The new passcode needs ' + MIN_PASS + ' or more characters.');
  setPass_(me.id, String(next));
  endSessions_(me.id, token);
  return {};
}

/* ---------------- Sheet helpers ---------------- */

function sheet_(name) {
  var sh = SpreadsheetApp.getActive().getSheetByName(name);
  if (!sh && name === CONTACTS) throw new Error('The sheet has not been upgraded to 2.0 yet. In Apps Script, run upgradeToV2.');
  if (!sh) throw new Error('Missing tab: ' + name);
  return sh;
}

function headers_(sh) {
  if (!sh.getLastColumn()) return [];
  return sh.getRange(1, 1, 1, sh.getLastColumn()).getValues()[0].map(function (h) { return String(h).trim(); });
}

function ymd_(v) {
  if (v instanceof Date && !isNaN(v)) return Utilities.formatDate(v, TZ, 'yyyy-MM-dd');
  return v === null || v === undefined ? '' : String(v).trim();
}

function toDate_(s) {
  if (s instanceof Date) return s;
  var m = /^(\d{4})-(\d{2})-(\d{2})$/.exec(String(s || '').trim());
  return m ? new Date(+m[1], +m[2] - 1, +m[3]) : '';
}

function today_() { return Utilities.formatDate(new Date(), TZ, 'yyyy-MM-dd'); }
function now_() { return Utilities.formatDate(new Date(), TZ, 'yyyy-MM-dd HH:mm'); }
function ukDate_(ymd) { var m = /^(\d{4})-(\d{2})-(\d{2})$/.exec(ymd || ''); return m ? m[3] + '/' + m[2] + '/' + m[1] : ymd; }

/** Text that starts with = + - or @ would turn into a formula. A leading apostrophe keeps it as plain text (it is not shown). */
function safeText_(v) { return typeof v === 'string' && /^[=+\-@]/.test(v) ? "'" + v : v; }

function cellValue_(k, v) {
  if (DATE_COLS.indexOf(k) >= 0) return toDate_(v);
  if (k === 'Chases') return v === '' || v === null ? '' : Number(v);
  if (k === 'Updated') return "'" + v;   // kept as text, so the time is not lost
  return safeText_(v === null || v === undefined ? '' : v);
}

function readTab_(name) {
  var sh = sheet_(name);
  var h = headers_(sh);
  var n = sh.getLastRow() - 1;
  if (n < 1 || !h.length) return [];
  var vals = sh.getRange(2, 1, n, h.length).getValues();
  return vals.filter(function (r) { return String(r[0]).trim() !== ''; }).map(function (r) {
    var o = {};
    h.forEach(function (k, i) { if (k) o[k] = ymd_(r[i]); });
    return o;
  });
}

function rowObj_(h, r) {
  var o = {};
  h.forEach(function (k, i) { if (k) o[k] = ymd_(r[i]); });
  return o;
}

/** Gives every named row without an ID a new one (ST-0001 style), across both tabs. */
function ensureIds_() {
  var max = 0, missing = [];
  [CONTACTS, ARCHIVE].forEach(function (name) {
    var sh = sheet_(name), h = headers_(sh), c = h.indexOf('ID'), n = sh.getLastRow() - 1;
    if (c < 0 || n < 1) return;
    var vals = sh.getRange(2, 1, n, h.length).getValues();
    vals.forEach(function (r, i) {
      var m = /^ST-(\d+)$/.exec(String(r[c]));
      if (m) max = Math.max(max, +m[1]);
      else if (String(r[0]).trim()) missing.push([sh, i + 2, c + 1]);
    });
  });
  missing.forEach(function (x) { x[0].getRange(x[1], x[2]).setValue(newId_(++max)); });
  return max;
}

function newId_(n) { return 'ST-' + (n < 10000 ? ('000' + n).slice(-4) : String(n)); }

function findRow_(sh, id) {
  var h = headers_(sh), c = h.indexOf('ID');
  var n = sh.getLastRow() - 1;
  if (n < 1 || c < 0 || !id) return -1;
  var ids = sh.getRange(2, c + 1, n, 1).getValues();
  for (var i = 0; i < ids.length; i++) if (String(ids[i][0]) === String(id)) return i + 2;
  return -1;
}

function dataVersion_() { return Number(PropertiesService.getScriptProperties().getProperty('DATA_VERSION') || 0); }
function bump_() { var p = PropertiesService.getScriptProperties(); p.setProperty('DATA_VERSION', String(Number(p.getProperty('DATA_VERSION') || 0) + 1)); }

/** Checks and tidies the fields the page sent. Unknown fields are ignored. */
function clean_(f, people) {
  var out = {};
  EDITABLE.forEach(function (k) {
    if (!Object.prototype.hasOwnProperty.call(f, k)) return;
    var v = f[k] === null || f[k] === undefined ? '' : String(f[k]).trim().slice(0, 5000);
    if (k === 'Type' && v && TYPES.indexOf(v) < 0) throw new Error('Unknown type: ' + v);
    if (k === 'Prospect status' && v && PROSPECT_STATUS.indexOf(v) < 0) throw new Error('Unknown prospect status: ' + v);
    if (k === 'Tier') { v = v.toUpperCase(); if (v && TIERS.indexOf(v) < 0) throw new Error('Tier must be A, B or C.'); }
    if (k === 'Lead source' && v && LEAD_SOURCES.indexOf(v) < 0) throw new Error('Unknown lead source: ' + v);
    if (k === 'Owner') { v = v.toLowerCase(); if (v && !people.some(function (p) { return p.id === v; })) throw new Error('Unknown owner: ' + v); }
    if (k === 'Last contacted' && v && !/^\d{4}-\d{2}-\d{2}$/.test(v)) throw new Error('Dates must be YYYY-MM-DD.');
    if (k === 'Email') v = v.toLowerCase();
    if (k === 'Name' && !v) throw new Error('A contact needs a name.');
    out[k] = v;
  });
  return out;
}

/** Appends rows to the Log tab in one go. changes = [[field, old, new], ...]. */
function log_(me, action, id, name, changes) {
  var sh = SpreadsheetApp.getActive().getSheetByName(LOG);
  if (!sh) return;
  var when = now_(), rows = (changes && changes.length ? changes : [['', '', '']]).map(function (c) {
    return ["'" + when, me ? me.name : 'Daily sync', action, id, safeText_(String(name || '')), c[0], safeText_(String(c[1] === undefined ? '' : c[1])), safeText_(String(c[2] === undefined ? '' : c[2]))];
  });
  var start = sh.getLastRow() + 1, need = start + rows.length - 1 - sh.getMaxRows();
  if (need > 0) sh.insertRowsAfter(sh.getMaxRows(), need + 100);
  sh.getRange(start, 1, rows.length, LOG_COLS.length).setValues(rows);
}

/* ---------------- Contacts ---------------- */

function update_(id, fields, me, action) {
  var sh = sheet_(CONTACTS), h = headers_(sh), row = findRow_(sh, id);
  if (row < 0) throw new Error('Contact not found. Someone may have archived them. Refresh to see the latest.');
  var cur = sh.getRange(row, 1, 1, h.length).getValues()[0];
  var get = function (k) { var i = h.indexOf(k); return i < 0 ? '' : ymd_(cur[i]); };
  var clean = clean_(fields, readPeople_());

  if (Object.prototype.hasOwnProperty.call(clean, 'Company') && clean.Company !== get('Company')) {
    var was = get('Company');
    if (was) clean['Job history'] = (get('Job history') ? get('Job history') + '\n' : '') + was + ' (until ' + ukDate_(today_()) + ')';
    if (!Object.prototype.hasOwnProperty.call(clean, 'Client code')) clean['Client code'] = codeFor_(clean.Company);
  }
  if (clean.Type === 'Client' && get('Type') !== 'Client') clean['Prospect status'] = '';

  var changes = [];
  Object.keys(clean).forEach(function (k) {
    var c = h.indexOf(k);
    if (c < 0) return;
    var oldV = ymd_(cur[c]), newV = clean[k];
    if (String(oldV) === String(newV)) return;
    sh.getRange(row, c + 1).setValue(cellValue_(k, newV));
    cur[c] = newV;
    if (k !== 'Job history') changes.push([k, oldV, newV]);
  });
  if (changes.length) {
    stamp_(sh, h, row, cur, me);
    log_(me, action, id, get('Name'), changes);
  }
  return { contact: rowObj_(h, cur) };
}

function stamp_(sh, h, row, cur, me) {
  var u = h.indexOf('Updated'), b = h.indexOf('Updated by'), when = now_();
  if (u >= 0) { sh.getRange(row, u + 1).setValue(cellValue_('Updated', when)); cur[u] = when; }
  if (b >= 0) { sh.getRange(row, b + 1).setValue(me.id); cur[b] = me.id; }
}

function addRows_(rows, me) {
  var sh = sheet_(CONTACTS), h = headers_(sh), people = readPeople_();
  var max = ensureIds_(), data = [], added = [], skipped = [];
  var known = {};
  readTab_(CONTACTS).concat(readTab_(ARCHIVE)).forEach(function (c) { if (c.Email) known[String(c.Email).toLowerCase()] = c.Name; });
  rows.forEach(function (o) {
    if (!o || !String(o.Name || '').trim()) return;
    var c = clean_(o, people);
    if (c.Email && known[c.Email]) { skipped.push({ name: c.Name, why: 'Already on the radar as ' + known[c.Email] }); return; }
    if (!c.Owner && me.owner) c.Owner = me.id;
    if (c.Company && !c['Client code']) c['Client code'] = codeFor_(c.Company);
    if (c.Type === 'Client') c['Prospect status'] = '';
    if (o['Met by']) c['Met by'] = String(o['Met by']).replace(/[^a-z0-9_,-]/gi, '').slice(0, 200);
    c.ID = newId_(++max);
    c.Added = today_();
    c.Updated = now_();
    c['Updated by'] = me.id;
    if (c.Email) known[c.Email] = c.Name;
    data.push(h.map(function (k) { return Object.prototype.hasOwnProperty.call(c, k) ? cellValue_(k, c[k]) : ''; }));
    var obj = {};
    h.forEach(function (k) { if (k) obj[k] = Object.prototype.hasOwnProperty.call(c, k) ? String(c[k]) : ''; });
    added.push(obj);
  });
  if (data.length) {
    var start = sh.getLastRow() + 1;
    var need = start + data.length - 1 - sh.getMaxRows();
    if (need > 0) sh.insertRowsAfter(sh.getMaxRows(), need + 50);
    sh.getRange(start, 1, data.length, h.length).setValues(data);
    added.forEach(function (c) { log_(me, 'Added', c.ID, c.Name, [['Type', '', c.Type || ''], ['Owner', '', c.Owner || '']]); });
  }
  return { added: added, skipped: skipped };
}

/** Sets the same fields on many contacts at once (the To sort page). Only the changed columns are written. */
function bulk_(ids, fields, me) {
  var f = {};
  BULK_FIELDS.forEach(function (k) { if (Object.prototype.hasOwnProperty.call(fields, k)) f[k] = fields[k]; });
  f = clean_(f, readPeople_());
  if (!Object.keys(f).length) throw new Error('Nothing to change.');
  var sh = sheet_(CONTACTS), h = headers_(sh), n = sh.getLastRow() - 1;
  if (n < 1) return { contacts: [] };
  var data = sh.getRange(2, 1, n, h.length).getValues();
  var idc = h.indexOf('ID'), want = {};
  ids.forEach(function (i) { want[String(i)] = true; });
  var cols = Object.keys(f).concat(['Updated', 'Updated by']);
  if (f.Type === 'Client') cols.push('Prospect status');
  var colIdx = cols.map(function (k) { return h.indexOf(k); }).filter(function (c) { return c >= 0; });
  var when = now_(), out = [];
  data.forEach(function (r) {
    if (!want[String(r[idc])]) return;
    var changes = [];
    Object.keys(f).forEach(function (k) {
      var c = h.indexOf(k); if (c < 0) return;
      var oldV = ymd_(r[c]);
      if (String(oldV) !== String(f[k])) { changes.push([k, oldV, f[k]]); r[c] = f[k]; }
    });
    var ps = h.indexOf('Prospect status');
    if (f.Type === 'Client' && ps >= 0 && ymd_(r[ps])) { changes.push(['Prospect status', ymd_(r[ps]), '']); r[ps] = ''; }
    if (!changes.length) return;
    r[h.indexOf('Updated')] = "'" + when;
    r[h.indexOf('Updated by')] = me.id;
    log_(me, 'Sorted', r[idc], r[h.indexOf('Name')], changes);
    out.push(rowObj_(h, r));
  });
  var uc = h.indexOf('Updated');
  var keep = function (v, c) {
    if (c === uc && typeof v === 'string' && v && v.charAt(0) !== "'") return "'" + v;   // keeps the time as text
    return typeof v === 'string' && v.charAt(0) === "'" ? v : safeText_(v);
  };
  if (out.length) colIdx.forEach(function (c) { sh.getRange(2, c + 1, n, 1).setValues(data.map(function (r) { return [keep(r[c], c)]; })); });
  return { contacts: out };
}

function move_(id, fromName, toName, me, action) {
  var from = sheet_(fromName), to = sheet_(toName);
  var row = findRow_(from, id);
  if (row < 0) throw new Error('Contact not found. Refresh to see the latest.');
  var fh = headers_(from), th = headers_(to);
  var vals = from.getRange(row, 1, 1, fh.length).getValues()[0];
  var out = th.map(function (k) { var i = fh.indexOf(k); return i < 0 ? '' : vals[i]; });
  var u = th.indexOf('Updated'), b = th.indexOf('Updated by');
  if (u >= 0) out[u] = "'" + now_();
  if (b >= 0) out[b] = me.id;
  var start = to.getLastRow() + 1;
  if (start > to.getMaxRows()) to.insertRowsAfter(to.getMaxRows(), 50);
  to.getRange(start, 1, 1, th.length).setValues([out]);
  SpreadsheetApp.flush();
  if (findRow_(to, id) > 0) from.deleteRow(row); // only delete once the copy is safely there
  else throw new Error('Could not copy the contact, so nothing was moved.');
  log_(me, action, id, vals[fh.indexOf('Name')], []);
  return { id: id, contact: rowObj_(th, out) };
}

/* ---------------- Companies (BOARD's code list) ---------------- */

function codes_() {
  var cache = CacheService.getScriptCache(), hit = cache.get('codes');
  if (hit) { try { return JSON.parse(hit); } catch (e) {} }
  var out = { list: [], error: '' };
  try {
    var sh = SpreadsheetApp.openById(CODE_SHEET_ID).getSheetByName(CODE_TAB);
    var vals = sh.getRange(1, 1, sh.getLastRow(), 2).getValues();
    vals.forEach(function (r) {
      var n = String(r[0]).trim(), c = String(r[1]).trim();
      if (n && c && !/client code/i.test(c)) out.list.push({ name: n, code: c });
    });
    out.list.sort(function (a, b) { return a.name.toLowerCase() < b.name.toLowerCase() ? -1 : 1; });
    cache.put('codes', JSON.stringify(out), 21600);
  } catch (e) {
    out.error = 'Could not read the Project Code Generator sheet (' + (e && e.message || e) + ').';
    cache.put('codes', JSON.stringify(out), 600);
  }
  return out;
}

function codeFor_(company) {
  var n = normName_(company);
  if (!n) return '';
  var hit = codes_().list.filter(function (x) { return normName_(x.name) === n; })[0];
  return hit ? hit.code : '';
}

/* ---------------- Gmail sync (A and B tier only) ---------------- */

function dailyGmailSync() {
  PropertiesService.getScriptProperties().setProperty('SYNC_POS', '0');
  continueGmailSync();
}

function continueGmailSync() {
  if (movedOn_()) return continueGmailSyncCloudflare_();
  var started = Date.now();
  var props = PropertiesService.getScriptProperties();
  var pos = +(props.getProperty('SYNC_POS') || 0);
  var sh = sheet_(CONTACTS), h = headers_(sh), n = sh.getLastRow() - 1;
  if (n < 1) return;
  var c = {};
  ['Tier', 'Email', 'Last email', 'Last email from', 'Chases', 'ID'].forEach(function (k) { c[k] = h.indexOf(k); });
  var vals = sh.getRange(2, 1, n, h.length).getValues();
  var me = myAddresses_();

  for (var i = pos; i < vals.length; i++) {
    if (Date.now() - started > RUN_LIMIT_MS) {
      props.setProperty('SYNC_POS', String(i));
      ScriptApp.newTrigger('continueGmailSync').timeBased().after(60 * 1000).create();
      bump_();
      return;
    }
    var r = vals[i];
    var tier = String(r[c.Tier]).trim().toUpperCase();
    var email = String(r[c.Email]).trim().toLowerCase();
    if ((tier !== 'A' && tier !== 'B') || !/^[^@\s]+@[^@\s]+\.[^@\s]+$/.test(email)) continue;
    var res = scanEmail_(email, me);
    if (!res) continue;
    // Write only if the row is still the same person (rows may have moved during the run)
    var row = findRow_(sh, r[c.ID]);
    if (row < 0) continue;
    sh.getRange(row, c['Last email'] + 1).setValue(toDate_(res.last));
    sh.getRange(row, c['Last email from'] + 1).setValue(res.from);
    sh.getRange(row, c.Chases + 1).setValue(res.chases);
  }
  props.setProperty('SYNC_POS', '0');
  ScriptApp.getProjectTriggers().forEach(function (t) {
    if (t.getHandlerFunction() === 'continueGmailSync') ScriptApp.deleteTrigger(t);
  });
  props.setProperty('LAST_SYNC', new Date().toISOString());
  bump_();
}

function myAddresses_() {
  var list = [Session.getEffectiveUser().getEmail()].concat(GmailApp.getAliases());
  return list.map(function (s) { return String(s).toLowerCase(); });
}

function addrs_(s) {
  return (String(s || '').toLowerCase().match(/[a-z0-9._%+'-]+@[a-z0-9.-]+\.[a-z]{2,}/g) || []);
}

/**
 * Looks at threads with one contact, by email address only.
 * - Their message: sent from their address.
 * - Our direct message: sent from one of my addresses with them in To (cc-only is ignored).
 * Last email = newest of those. Chases = our direct sends after their last message,
 * counted only in threads where our direct send is the newest message.
 */
function scanEmail_(email, me) {
  var q = '(from:' + email + ' OR to:' + email + ') newer_than:' + GMAIL_YEARS + 'y';
  var threads = GmailApp.search(q, 0, GMAIL_MAX_THREADS);
  if (!threads.length) return null;
  var perThread = GmailApp.getMessagesForThreads(threads);
  var theirLast = 0, last = 0, lastFrom = '';
  var threadMsgs = perThread.map(function (msgs) {
    return msgs.map(function (m) {
      var from = addrs_(m.getFrom())[0] || '';
      var t = m.getDate().getTime();
      var kind = '';
      if (from === email) kind = 'them';
      else if (me.indexOf(from) >= 0 && addrs_(m.getTo()).indexOf(email) >= 0) kind = 'us';
      if (kind === 'them' && t > theirLast) theirLast = t;
      if (kind && t > last) { last = t; lastFrom = kind; }
      return { kind: kind, t: t };
    }).filter(function (x) { return x.kind; });
  });
  if (!last) return null;
  var chases = 0;
  threadMsgs.forEach(function (msgs) {
    if (!msgs.length) return;
    msgs.sort(function (a, b) { return a.t - b.t; });
    if (msgs[msgs.length - 1].kind !== 'us') return;
    msgs.forEach(function (x) { if (x.kind === 'us' && x.t > theirLast) chases++; });
  });
  return { last: Utilities.formatDate(new Date(last), TZ, 'yyyy-MM-dd'), from: lastFrom, chases: chases };
}

/* ---------------- Nightly backup ---------------- */

function backupFolder_() {
  var props = PropertiesService.getScriptProperties();
  var id = props.getProperty('BACKUP_FOLDER');
  if (id) { try { return DriveApp.getFolderById(id); } catch (e) {} }
  var it = DriveApp.getFoldersByName(BACKUP_FOLDER_NAME);
  var folder = it.hasNext() ? it.next() : DriveApp.createFolder(BACKUP_FOLDER_NAME);
  props.setProperty('BACKUP_FOLDER', folder.getId());
  return folder;
}

/** Saves a plain copy of every tab (values only, no script attached). Keeps the newest 30. */
function nightlyBackup() {
  if (movedOn_()) return nightlyBackupCloudflare_();
  var src = SpreadsheetApp.getActive();
  var name = 'Client Radar backup ' + today_();
  var copy = SpreadsheetApp.create(name);
  var tabs = [CONTACTS, OLD_CONTACTS, ARCHIVE, PEOPLE, LOG], made = [];
  tabs.forEach(function (tab) {
    var s = src.getSheetByName(tab);
    if (!s) return;
    var vals = s.getDataRange().getValues();
    var t = copy.insertSheet(tab);
    if (vals.length && vals[0].length) {
      // a new tab is 1000 rows by 26 columns, so make room first (Contacts has 27 columns)
      if (t.getMaxColumns() < vals[0].length) t.insertColumnsAfter(t.getMaxColumns(), vals[0].length - t.getMaxColumns());
      if (t.getMaxRows() < vals.length) t.insertRowsAfter(t.getMaxRows(), vals.length - t.getMaxRows());
      t.getRange(1, 1, vals.length, vals[0].length).setValues(vals);
    }
    made.push(tab);
  });
  copy.getSheets().forEach(function (s) { if (made.indexOf(s.getName()) < 0 && copy.getSheets().length > 1) copy.deleteSheet(s); });
  var file = DriveApp.getFileById(copy.getId());
  file.moveTo(backupFolder_());

  var files = [], it = backupFolder_().getFiles();
  while (it.hasNext()) files.push(it.next());
  files.sort(function (a, b) { return b.getDateCreated() - a.getDateCreated(); });
  files.slice(BACKUPS_TO_KEEP).forEach(function (f) { f.setTrashed(true); });
}

/* ---------------- To sort: people met who are not on the radar (calendar, read only) ---------------- */

/** Calendars often give "Surname, First". Turn that into "First Surname". */
function flipComma_(s) {
  var m = /^([^,]+),\s*([^,]+)$/.exec(String(s || '').trim());
  return m ? m[2].trim() + ' ' + m[1].trim() : String(s || '').trim();
}

function normName_(s) {
  return String(s || '').toLowerCase().replace(/\(.*?\)/g, '').replace(/[^a-z0-9 ]/g, '').replace(/\s+/g, ' ').trim();
}

/** Keys a name can be matched on: the full name, and first + last word. */
function nameKeys_(s) {
  var n = normName_(flipComma_(s)), w = n.split(' ').filter(Boolean), keys = [];
  if (n) keys.push(n);
  if (w.length > 2) keys.push(w[0] + ' ' + w[w.length - 1]);
  return keys;
}

function domainOf_(email) { return String(email).toLowerCase().split('@')[1] || ''; }

function companyFromDomain_(d) {
  if (!d || FREE_MAIL.indexOf(d) >= 0) return '';
  var stem = d.replace(/\.(co|com|org|net|ac|gov)\.[a-z]{2}$/, '').replace(/\.[a-z]{2,}$/, '').split('.').pop();
  return stem.charAt(0).toUpperCase() + stem.slice(1);
}

function nameFromEmail_(email) {
  return String(email).split('@')[0].replace(/[._\-]+/g, ' ').replace(/\b\w/g, function (c) { return c.toUpperCase(); });
}

function isAutomated_(email) {
  return /(^|[._\-])(no[._\-]?reply|do[._\-]?not[._\-]?reply|donotreply|mailer[._\-]?daemon|bounces?|notifications?|calendar[._\-]?notification)([._\-]|@)/.test(email) ||
    /@(resource|group)\.calendar\.google\.com$/.test(email);
}

function getIgnore_() {
  var raw = PropertiesService.getScriptProperties().getProperty('IGNORE');
  var o = {};
  try { o = JSON.parse(raw || '{}'); } catch (e) {}
  return { emails: o.emails || [], domains: o.domains || [] };
}

function setIgnore_(kind, value, on) {
  value = String(value || '').toLowerCase().trim();
  if (!value) throw new Error('Nothing to ignore.');
  if (kind !== 'email' && kind !== 'domain') throw new Error('Unknown ignore type');
  if (kind === 'domain' && FREE_MAIL.indexOf(value) >= 0) throw new Error('Cannot ignore a whole free email domain.');
  var ign = getIgnore_(), key = kind === 'email' ? 'emails' : 'domains';
  var i = ign[key].indexOf(value);
  if (on && i < 0) ign[key].push(value);
  if (!on && i >= 0) ign[key].splice(i, 1);
  PropertiesService.getScriptProperties().setProperty('IGNORE', JSON.stringify(ign));
  return ign;
}

/** Everyone already on the radar or in the Archive, as lookup tables. */
function knownPeople_() {
  var emails = {}, names = {}, domainCompany = {}, companies = {};
  readTab_(CONTACTS).concat(readTab_(ARCHIVE)).forEach(function (c) {
    var e = String(c.Email || '').toLowerCase().trim();
    if (e) {
      emails[e] = true;
      var d = domainOf_(e);
      if (FREE_MAIL.indexOf(d) < 0 && c.Company && !domainCompany[d]) domainCompany[d] = c.Company;
    }
    nameKeys_(c.Name).forEach(function (k) { names[k] = true; });
    var co = normName_(c.Company);
    if (co) companies[co] = true;
  });
  return { emails: emails, names: names, domainCompany: domainCompany, companies: companies };
}

/**
 * External people from the last MEETING_DAYS days of calendar events who are not yet on the radar.
 * all = false: only the signed-in person's calendar. all = true: everyone with Calendar = Yes.
 * Nothing is written to the sheet here.
 */
function meetings_(me, all) {
  var people = readPeople_().filter(function (p) { return p.active && p.calendar && p.email; });
  var who = all ? people : people.filter(function (p) { return p.id === me.id; });
  var ign = getIgnore_();
  if (!who.length) {
    return { list: [], ignored: ign, days: MEETING_DAYS, problems: [all ? 'Nobody has Calendar set to Yes in the People tab.' : 'Your calendar is not switched on yet. In the sheet, set Calendar to Yes for you in the People tab.'] };
  }
  var end = new Date(), start = new Date(end.getTime() - MEETING_DAYS * 864e5);
  start.setHours(0, 0, 0, 0);
  var known = knownPeople_(), found = {}, problems = [];
  var NO = CalendarApp.GuestStatus.NO;
  var owner = String(Session.getEffectiveUser().getEmail() || '').toLowerCase();

  who.forEach(function (p) {
    var cal = null;
    try { cal = p.email === owner ? CalendarApp.getDefaultCalendar() : CalendarApp.getCalendarById(p.email); } catch (e) {}
    if (!cal) { problems.push('Cannot see ' + p.name + '\'s calendar. Ask them to share it with ' + owner + ' with "See all event details".'); return; }
    cal.getEvents(start, end).forEach(function (ev) {
      if (ev.isAllDayEvent()) return;
      if (ev.getStartTime() > end) return;
      if (p.email === owner) { if (ev.getMyStatus() === NO) return; }
      else { var self = ev.getGuestByEmail(p.email); if (self && self.getGuestStatus() === NO) return; }
      var guests = ev.getGuestList(true);
      if (guests.length > MAX_GUESTS_PER_EVENT) return;
      guests.forEach(function (g) {
        if (g.getGuestStatus() === NO) return;
        var email = String(g.getEmail() || '').toLowerCase().trim();
        var d = domainOf_(email);
        if (!email || OWN_DOMAINS.indexOf(d) >= 0) return;
        if (isAutomated_(email)) return;
        if (ign.emails.indexOf(email) >= 0 || ign.domains.indexOf(d) >= 0) return;
        if (known.emails[email]) return;
        var name = String(g.getName() || '').trim();
        if (!name || name.indexOf('@') >= 0) name = nameFromEmail_(email);
        name = flipComma_(name);
        if (nameKeys_(name).some(function (k) { return known.names[k]; })) return;
        var date = Utilities.formatDate(ev.getStartTime(), TZ, 'yyyy-MM-dd');
        var f = found[email];
        if (!f) {
          var company = known.domainCompany[d] || companyFromDomain_(d);
          f = found[email] = {
            email: email, name: name, company: company, domain: d,
            freeMail: FREE_MAIL.indexOf(d) >= 0,
            companyOnBoard: !!(known.domainCompany[d] || (company && known.companies[normName_(company)])),
            date: date, title: ev.getTitle(), count: 0, metBy: []
          };
        }
        f.count++;
        if (f.metBy.indexOf(p.id) < 0) f.metBy.push(p.id);
        if (date > f.date) { f.date = date; f.title = ev.getTitle(); }
      });
    });
  });

  var list = Object.keys(found).map(function (k) { return found[k]; });
  list.sort(function (a, b) { return b.date.localeCompare(a.date) || a.name.localeCompare(b.name); });
  return { list: list, ignored: ign, days: MEETING_DAYS, problems: problems };
}

/* ---------------- Recent Meetings (three week calendar view) ---------------- */

/** Adds n days to a YYYY-MM-DD date. */
function addDays_(ymd, n) {
  var m = /^(\d{4})-(\d{2})-(\d{2})$/.exec(ymd);
  var d = new Date(Date.UTC(+m[1], +m[2] - 1, +m[3] + n));
  return d.toISOString().slice(0, 10);
}

/** The Monday of last week, as YYYY-MM-DD (London time). */
function lastMonday_() {
  var dow = Number(Utilities.formatDate(new Date(), TZ, 'u')); // 1 = Monday ... 7 = Sunday
  return addDays_(today_(), -(dow - 1) - 7);
}

/** Everyone on the radar or in the Archive, for matching meeting guests. */
function radarIndex_() {
  var byEmail = {}, byName = {}, byDomain = {};
  function add(c, archived) {
    var o = { id: c.ID || '', name: c.Name || '', company: c.Company || '', type: archived ? 'Archived' : (c.Type || ''), tier: c.Tier || '' };
    var e = String(c.Email || '').toLowerCase().trim();
    if (e && !byEmail[e]) byEmail[e] = o;
    nameKeys_(c.Name).forEach(function (k) { if (!byName[k]) byName[k] = o; });
    var d = domainOf_(e);
    if (d && FREE_MAIL.indexOf(d) < 0 && !archived) {
      var x = byDomain[d] = byDomain[d] || { company: o.company, clients: 0, prospects: 0 };
      if (o.type === 'Client') x.clients++;
      if (o.type === 'Prospect') x.prospects++;
    }
  }
  readTab_(CONTACTS).forEach(function (c) { add(c, false); });
  readTab_(ARCHIVE).forEach(function (c) { add(c, true); });
  return { byEmail: byEmail, byName: byName, byDomain: byDomain };
}

/** How one guest stands against the radar: client, prospect, tosort, archived, ignored, free (personal email we do not know) or new. */
function guestStatus_(email, name, idx, ign) {
  var d = domainOf_(email);
  var hit = idx.byEmail[email] || null;
  if (!hit) nameKeys_(name).some(function (k) { hit = idx.byName[k] || null; return !!hit; });
  var g = { name: name, email: email, company: '', status: 'new', id: '', tier: '' };
  /* Suppliers (anyone ignored in To sort) always count as other, even if they are on the radar */
  if (ign.emails.indexOf(email) >= 0 || ign.domains.indexOf(d) >= 0) { g.status = 'ignored'; if (hit) { g.name = hit.name || name; g.company = hit.company; } else if (FREE_MAIL.indexOf(d) < 0) g.company = companyFromDomain_(d); return g; }
  if (hit) {
    g.name = hit.name || name; g.company = hit.company; g.id = hit.id; g.tier = hit.tier;
    g.status = hit.type === 'Client' ? 'client' : hit.type === 'Prospect' ? 'prospect' : hit.type === 'Archived' ? 'archived' : 'tosort';
    return g;
  }
  if (FREE_MAIL.indexOf(d) >= 0) { g.status = 'free'; return g; }
  var co = idx.byDomain[d];
  g.company = (co && co.company) || companyFromDomain_(d);
  if (co && co.clients) g.status = 'clientco';        // someone new, at a company we already work with
  else if (co && co.prospects) g.status = 'prospectco';
  return g;
}

/** What kind of meeting this is, before any mark: lp, internal, prospect, project, client or other. */
function autoKind_(title, guests) {
  if (LP_WORDS.test(title)) return 'lp';
  if (!guests.length) return 'internal';
  var has = function (s) { return guests.some(function (g) { return s.indexOf(g.status) >= 0; }); };
  if (has(['prospect', 'prospectco'])) return 'prospect';
  /* A meeting with a client is a client meeting, even if they bring along someone new (a partner agency, say). */
  if (has(['client', 'clientco'])) return PROJECT_WORDS.test(title) ? 'project' : 'client';
  if (has(['new'])) return 'prospect';
  return 'other';
}

function kindWithMark_(auto, mark, guests) {
  if (auto === 'lp' || auto === 'internal' || !mark) return auto;
  if (mark === 'project') return 'project';
  if (mark === 'lead') return 'prospect';
  if (mark === 'notlead') return guests.some(function (g) { return g.status === 'client' || g.status === 'clientco'; }) ? 'client' : 'other';
  return auto;
}

function readMarks_() {
  var out = {}, sh = SpreadsheetApp.getActive().getSheetByName(MARKS);
  if (!sh) return out;
  readTab_(MARKS).forEach(function (r) { if (r.Event && MARKS_ALLOWED.indexOf(r.Mark) >= 0) out[r.Event] = { mark: r.Mark, by: r.By, when: r.When }; });
  return out;
}

/** Saves (or clears, when mark is empty) the mark on a meeting. A repeating meeting shares one mark. */
function setMark_(event, mark, title, me) {
  event = String(event || '').trim(); mark = String(mark || '').trim();
  if (!event) throw new Error('No meeting given.');
  if (mark && MARKS_ALLOWED.indexOf(mark) < 0) throw new Error('Unknown mark: ' + mark);
  var ss = SpreadsheetApp.getActive(), sh = ss.getSheetByName(MARKS);
  if (!sh) { sh = ss.insertSheet(MARKS); sh.getRange(1, 1, 1, MARK_COLS.length).setValues([MARK_COLS]); sh.setFrozenRows(1); }
  var n = sh.getLastRow() - 1, row = -1;
  if (n > 0) {
    var ids = sh.getRange(2, 1, n, 1).getValues();
    for (var i = 0; i < ids.length; i++) if (String(ids[i][0]) === event) { row = i + 2; break; }
  }
  if (!mark) { if (row > 0) sh.deleteRow(row); return { event: event, mark: '' }; }
  var vals = [[event, safeText_(String(title || '').slice(0, 200)), mark, me.name, "'" + now_()]];
  if (row > 0) sh.getRange(row, 1, 1, MARK_COLS.length).setValues(vals);
  else sh.getRange(sh.getLastRow() + 1, 1, 1, MARK_COLS.length).setValues(vals);
  return { event: event, mark: mark, by: me.name };
}

/**
 * Monday to Friday of last week, this week and next week, from everyone with Calendar = Yes.
 * A meeting both people are in shows once, with both of them on it. Read only, apart from marks.
 */
function weekMeetings_() {
  var people = readPeople_().filter(function (p) { return p.active && p.calendar && p.email; });
  var mon = lastMonday_(), weeks = [mon, addDays_(mon, 7), addDays_(mon, 14)], days = {};
  weeks.forEach(function (w) { for (var i = 0; i < 5; i++) days[addDays_(w, i)] = true; });
  var out = { weeks: weeks, today: today_(), events: [], problems: [] };
  if (!people.length) { out.problems.push('Nobody has Calendar set to Yes in the People tab.'); return out; }

  var start = new Date(addDays_(mon, -1) + 'T12:00:00Z'), end = new Date(addDays_(mon, 19) + 'T12:00:00Z');
  var idx = radarIndex_(), ign = getIgnore_(), marks = readMarks_(), found = {};
  var NO = CalendarApp.GuestStatus.NO;
  var owner = String(Session.getEffectiveUser().getEmail() || '').toLowerCase();

  people.forEach(function (p) {
    var cal = null;
    try { cal = p.email === owner ? CalendarApp.getDefaultCalendar() : CalendarApp.getCalendarById(p.email); } catch (e) {}
    if (!cal) { out.problems.push('Cannot see ' + p.name + '\'s calendar. Ask them to share it with ' + owner + ' with "See all event details".'); return; }
    cal.getEvents(start, end).forEach(function (ev) {
      if (ev.isAllDayEvent()) return;
      var date = Utilities.formatDate(ev.getStartTime(), TZ, 'yyyy-MM-dd');
      if (!days[date]) return;
      if (p.email === owner) { if (ev.getMyStatus() === NO) return; }
      else { var self = ev.getGuestByEmail(p.email); if (self && self.getGuestStatus() === NO) return; }
      var time = Utilities.formatDate(ev.getStartTime(), TZ, 'HH:mm');
      var key = ev.getId() + '|' + date + 'T' + time;
      if (found[key]) { if (found[key].who.indexOf(p.id) < 0) found[key].who.push(p.id); return; }

      var all = ev.getGuestList(true);
      if (all.length > MAX_GUESTS_PER_EVENT) return;   // webinars and parties
      var ext = [], ours = 0;
      all.forEach(function (g) {
        var email = String(g.getEmail() || '').toLowerCase().trim();
        if (!email || isAutomated_(email)) return;
        if (OWN_DOMAINS.indexOf(domainOf_(email)) >= 0) { ours++; return; }
        if (g.getGuestStatus() === NO) return;
        var name = String(g.getName() || '').trim();
        if (!name || name.indexOf('@') >= 0) name = nameFromEmail_(email);
        ext.push(guestStatus_(email, flipComma_(name), idx, ign));
      });
      if (!ext.length && ours < 2) return;   // personal blocks with nobody else in them

      var title = String(ev.getTitle() || '(No title)');
      var m = marks[ev.getId()] || null;
      var auto = autoKind_(title, ext);
      var rank = { client: 0, prospect: 0, clientco: 1, prospectco: 1, tosort: 2, new: 2, archived: 3, ignored: 3, free: 4 };
      var lead = ext.slice().sort(function (x, y) { return rank[x.status] - rank[y.status]; })[0];
      found[key] = {
        key: key, id: ev.getId(), date: date, start: time, end: Utilities.formatDate(ev.getEndTime(), TZ, 'HH:mm'),
        title: title, who: [p.id], auto: auto, mark: m ? m.mark : '', markBy: m ? m.by : '',
        kind: kindWithMark_(auto, m ? m.mark : '', ext),
        company: lead ? (lead.company || (lead.status === 'free' ? lead.name : '')) : '',
        guests: ext
      };
    });
  });

  out.events = Object.keys(found).map(function (k) { return found[k]; });
  out.events.sort(function (a, b) { return (a.date + a.start).localeCompare(b.date + b.start) || a.title.localeCompare(b.title); });
  return out;
}


/* ---------------- 3.0.0: helper for Client Radar on Cloudflare ---------------- */

function movedOn_() { return PropertiesService.getScriptProperties().getProperty('MOVED') === 'yes'; }
function workerUrl_() { return String(PropertiesService.getScriptProperties().getProperty('WORKER_URL') || WORKER_URL).replace(/\/+$/, ''); }
function helperKey_() { return String(PropertiesService.getScriptProperties().getProperty('HELPER_KEY') || ''); }

/** Run once on the switch-over evening: the Sheet's page stops working and points people to Cloudflare. */
function clientRadarHasMoved() {
  PropertiesService.getScriptProperties().setProperty('MOVED', 'yes');
  bump_();   // open pages reload, and are then told where to go
  Logger.log('Done. The Sheet is now read only for Client Radar, and the daily Gmail check and nightly backup work against ' + workerUrl_() + '.');
}

/** Turns the move back: the Sheet's page works again. Anything changed on Cloudflare since is NOT copied back. */
function clientRadarMovedUndo() {
  PropertiesService.getScriptProperties().deleteProperty('MOVED');
  bump_();
  Logger.log('Undone. The Sheet\'s page works again.');
}

/** The Worker asks for something only Google can do. It must send the shared key. */
function helper_(a, req) {
  var want = helperKey_();
  if (want.length < 20 || String(req.key || '') !== want) { Utilities.sleep(300); return { ok: false, error: 'AUTH' }; }
  if (a === 'export') return { ok: true, data: export_() };
  return { ok: true, data: calendarEvents_(req.people || [], req.from, req.to) };
}

/** The whole Sheet as data, for the copy tool. */
function export_() {
  var lock = LockService.getScriptLock();
  if (!lock.tryLock(20000)) throw new Error('BUSY: Someone is saving in the Sheet right now. Try again in a moment.');
  try {
    if (!movedOn_()) ensureIds_();
    var ss = SpreadsheetApp.getActive();
    return {
      server: VERSION,
      contacts: readTab_(CONTACTS),
      archive: readTab_(ARCHIVE),
      people: readPeople_(),
      log: ss.getSheetByName(LOG) ? readTab_(LOG) : [],
      marks: ss.getSheetByName(MARKS) ? readTab_(MARKS) : [],
      ignore: getIgnore_(),
      lastSync: PropertiesService.getScriptProperties().getProperty('LAST_SYNC') || ''
    };
  } finally {
    lock.releaseLock();
  }
}

/**
 * Raw calendar events for each person between from and to (ISO times). Read only.
 * All-day events, events the person said no to, and big events (webinars, parties) are left out,
 * as Client Radar skips them anyway.
 */
function calendarEvents_(people, from, to) {
  var start = new Date(from), end = new Date(to);
  if (isNaN(start) || isNaN(end) || end - start > 40 * 864e5) throw new Error('Bad calendar window');
  var NO = CalendarApp.GuestStatus.NO;
  var owner = String(Session.getEffectiveUser().getEmail() || '').toLowerCase();
  var out = [];
  people.slice(0, 30).forEach(function (p) {
    var email = String(p.email || '').toLowerCase().trim(), id = String(p.id || '');
    var name = String(p.name || id);
    var cal = null;
    try { cal = email === owner ? CalendarApp.getDefaultCalendar() : CalendarApp.getCalendarById(email); } catch (e) {}
    if (!cal) { out.push({ id: id, problem: 'Cannot see ' + name + '\'s calendar. Ask them to share it with ' + owner + ' with "See all event details".' }); return; }
    var events = [];
    cal.getEvents(start, end).forEach(function (ev) {
      if (ev.isAllDayEvent()) return;
      var declined = false;
      if (email === owner) declined = ev.getMyStatus() === NO;
      else { var self = ev.getGuestByEmail(email); declined = !!(self && self.getGuestStatus() === NO); }
      if (declined) return;
      var guests = ev.getGuestList(true);
      if (guests.length > MAX_GUESTS_PER_EVENT) return;
      events.push({
        id: ev.getId(), title: String(ev.getTitle() || ''), start: ev.getStartTime().toISOString(), end: ev.getEndTime().toISOString(),
        allDay: false, declined: false,
        guests: guests.map(function (g) { return { email: String(g.getEmail() || ''), name: String(g.getName() || ''), no: g.getGuestStatus() === NO }; })
      });
    });
    out.push({ id: id, events: events });
  });
  return { owner: owner, people: out };
}

/** Calls Client Radar on Cloudflare: POST /api/helper with the shared key. */
function worker_(action, params) {
  var key = helperKey_();
  if (!key) throw new Error('HELPER_KEY is not set in Script Properties (Client Radar > Admin > Connect the Sheet).');
  var res = UrlFetchApp.fetch(workerUrl_() + '/api/helper', {
    method: 'post', contentType: 'application/json', muteHttpExceptions: true,
    headers: { Authorization: 'Bearer ' + key },
    payload: JSON.stringify(Object.assign({ action: action }, params || {}))
  });
  var j = {};
  try { j = JSON.parse(res.getContentText()); } catch (e) { throw new Error('Client Radar answered ' + res.getResponseCode() + ' with something that is not JSON.'); }
  if (!j.ok) throw new Error('Client Radar said: ' + (j.error === 'AUTH' ? 'the key does not match (HELPER_KEY)' : j.error));
  return j.data;
}

/** The daily Gmail check, after the move: the list comes from Cloudflare and the answers go back there. */
function continueGmailSyncCloudflare_() {
  var started = Date.now();
  var props = PropertiesService.getScriptProperties();
  var pos = +(props.getProperty('SYNC_POS') || 0);
  var list = worker_('gmailList').contacts || [];
  var me = myAddresses_(), results = [];
  var flush = function (done) { if (results.length || done) worker_('gmailSave', { results: results, done: !!done }); results = []; };
  for (var i = pos; i < list.length; i++) {
    if (Date.now() - started > RUN_LIMIT_MS) {
      flush(false);
      props.setProperty('SYNC_POS', String(i));
      ScriptApp.newTrigger('continueGmailSync').timeBased().after(60 * 1000).create();
      return;
    }
    var res = scanEmail_(list[i].email, me);
    if (res) results.push({ id: list[i].id, last: res.last, from: res.from, chases: res.chases });
    if (results.length >= 100) flush(false);
  }
  flush(true);
  props.setProperty('SYNC_POS', '0');
  ScriptApp.getProjectTriggers().forEach(function (t) {
    if (t.getHandlerFunction() === 'continueGmailSync') ScriptApp.deleteTrigger(t);
  });
  props.setProperty('LAST_SYNC', new Date().toISOString());
}

/** The nightly backup, after the move: a plain Sheet copy of Client Radar's database. Keeps the newest 30. */
function nightlyBackupCloudflare_() {
  var d = worker_('backup');
  var copy = SpreadsheetApp.create('Client Radar backup ' + today_() + ' (Cloudflare)');
  var tabs = [[CONTACTS, d.contacts], [ARCHIVE, d.archive], [PEOPLE, d.people], [LOG, d.log], [MARKS, d.marks]];
  tabs.forEach(function (x) {
    var rows = x[1] || [], cols = [];
    rows.forEach(function (r) { Object.keys(r).forEach(function (k) { if (cols.indexOf(k) < 0) cols.push(k); }); });
    var t = copy.insertSheet(x[0]);
    if (!cols.length) return;
    var vals = [cols].concat(rows.map(function (r) { return cols.map(function (k) { var v = r[k]; return safeText_(v === null || v === undefined ? '' : String(v)); }); }));
    if (t.getMaxColumns() < cols.length) t.insertColumnsAfter(t.getMaxColumns(), cols.length - t.getMaxColumns());
    if (t.getMaxRows() < vals.length) t.insertRowsAfter(t.getMaxRows(), vals.length - t.getMaxRows());
    t.getRange(1, 1, vals.length, cols.length).setNumberFormat('@').setValues(vals);
  });
  copy.getSheets().forEach(function (s) { if (tabs.every(function (x) { return x[0] !== s.getName(); })) copy.deleteSheet(s); });
  DriveApp.getFileById(copy.getId()).moveTo(backupFolder_());
  var files = [], it = backupFolder_().getFiles();
  while (it.hasNext()) files.push(it.next());
  files.sort(function (a, b) { return b.getDateCreated() - a.getDateCreated(); });
  files.slice(BACKUPS_TO_KEEP).forEach(function (f) { f.setTrashed(true); });
}
