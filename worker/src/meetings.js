// To sort and Recent Meetings. Only Google can read calendars, so the Worker asks the Sheet's script for the raw
// events (at most every 10 minutes, or when someone presses Check now) and keeps them. Everything else, matching
// guests against the radar, works here, with the rules of Code.gs 2.4.0.
import { CONTACTS, ARCHIVE, OWN_DOMAINS, MEETING_DAYS, MAX_GUESTS_PER_EVENT, FREE_MAIL, PROJECT_WORDS, LP_WORDS, CALENDAR_FRESH_MS } from './consts.js';
import { getMeta, setMeta, today, addDays, dowLondon, ymdLondon, hmLondon, nowLondon } from './db.js';
import { readPeople, readTab, getIgnore, readMarks, readLinkedin, normName, flipComma, nameKeys, domainOf, companyFromDomain, nameFromEmail, isAutomated, PlainError } from './radar.js';
import { callSheet } from './sheet.js';

const lastMonday = () => addDays(today(), -(dowLondon() - 1) - 7);

/** The window both views need: 14 days back for To sort, last Monday to the Friday after next for Recent Meetings. */
function windowNow() {
  const mon = lastMonday();
  const fromA = new Date(addDays(today(), -MEETING_DAYS) + 'T00:00:00Z').getTime() - 3600e3;
  const fromB = new Date(addDays(mon, -1) + 'T12:00:00Z').getTime();
  return { from: new Date(Math.min(fromA, fromB)).toISOString(), to: new Date(addDays(mon, 19) + 'T12:00:00Z').toISOString() };
}

/** The calendars, from the saved copy or freshly from Google. */
export async function calendars(env, force) {
  const people = (await readPeople(env)).filter(p => p.active && p.calendar && p.email);
  let saved = null;
  try { saved = JSON.parse(await getMeta(env, 'cal', '')); } catch (e) {}
  const want = people.map(p => p.id + ':' + p.email).join(',');
  if (!force && saved && saved.want === want && Date.now() - saved.at < CALENDAR_FRESH_MS) return { people, cal: saved };
  if (!people.length) return { people, cal: { at: Date.now(), owner: '', people: [], want } };
  try {
    const w = windowNow();
    const d = await callSheet(env, 'calendar', { people: people.map(p => ({ id: p.id, name: p.name, email: p.email })), from: w.from, to: w.to }, 40000);
    const cal = { at: Date.now(), owner: String(d.owner || ''), people: d.people || [], want };
    await setMeta(env, 'cal', JSON.stringify(cal));
    return { people, cal };
  } catch (e) {
    if (saved) return { people, cal: Object.assign({}, saved, { stale: String(e.message || e) }) };
    throw new PlainError('Could not read the calendars from Google just now (' + (e.message || e) + '). Try again in a minute.');
  }
}

function checkedLine(cal) {
  const t = cal.at ? hmLondon(new Date(cal.at)) : '';
  if (cal.stale) return 'Showing calendars from ' + t + ': Google could not be reached just now.';
  return t ? 'Calendars checked at ' + t + '.' : '';
}

/** Everyone on the radar or in the Archive, as lookup tables (To sort). */
async function knownPeople(env) {
  const emails = {}, names = {}, domainCompany = {}, companies = {};
  for (const c of [...await readTab(env, CONTACTS), ...await readTab(env, ARCHIVE)]) {
    const e = String(c.Email || '').toLowerCase().trim();
    if (e) {
      emails[e] = true;
      const d = domainOf(e);
      if (!FREE_MAIL.includes(d) && c.Company && !domainCompany[d]) domainCompany[d] = c.Company;
    }
    nameKeys(c.Name).forEach(k => { names[k] = true; });
    const co = normName(c.Company);
    if (co) companies[co] = true;
  }
  return { emails, names, domainCompany, companies };
}

const problemsFor = (cal, people) => {
  const out = [];
  for (const p of cal.people || []) if (p.problem) out.push(p.problem);
  return out;
};

/** External people from the last 14 days of meetings who are not yet on the radar. all = everyone's calendars. */
export async function meetings(env, me, all, force) {
  const { people, cal } = await calendars(env, force);
  const ign = await getIgnore(env);
  const who = all ? people : people.filter(p => p.id === me.id);
  if (!who.length) {
    return { list: [], ignored: ign, days: MEETING_DAYS, problems: [all ? 'Nobody has Calendar switched on in People.' : 'Your calendar is not switched on yet. An admin can switch Calendar on for you in Admin > People.'], checked: '' };
  }
  const end = Date.now(), start = new Date(addDays(today(), -MEETING_DAYS) + 'T00:00:00').getTime() - 86400e3;
  const known = await knownPeople(env), found = {}, problems = [];
  const byId = Object.fromEntries((cal.people || []).map(p => [p.id, p]));
  for (const p of who) {
    const c = byId[p.id];
    if (!c) continue;
    if (c.problem) { problems.push(c.problem); continue; }
    for (const ev of c.events || []) {
      const st = Date.parse(ev.start);
      if (ev.allDay || ev.declined) continue;
      if (st > end || ymdLondon(new Date(st)) < addDays(today(), -MEETING_DAYS)) continue;
      const guests = ev.guests || [];
      if (guests.length > MAX_GUESTS_PER_EVENT) continue;
      for (const g of guests) {
        if (g.no) continue;
        const email = String(g.email || '').toLowerCase().trim();
        const d = domainOf(email);
        if (!email || OWN_DOMAINS.includes(d)) continue;
        if (isAutomated(email)) continue;
        if (ign.emails.includes(email) || ign.domains.includes(d)) continue;
        if (known.emails[email]) continue;
        let name = String(g.name || '').trim();
        if (!name || name.includes('@')) name = nameFromEmail(email);
        name = flipComma(name);
        if (nameKeys(name).some(k => known.names[k])) continue;
        const date = ymdLondon(new Date(st));
        let f = found[email];
        if (!f) {
          const company = known.domainCompany[d] || companyFromDomain(d);
          f = found[email] = {
            email, name, company, domain: d, freeMail: FREE_MAIL.includes(d),
            companyOnBoard: !!(known.domainCompany[d] || (company && known.companies[normName(company)])),
            date, title: ev.title, count: 0, metBy: []
          };
        }
        f.count++;
        if (!f.metBy.includes(p.id)) f.metBy.push(p.id);
        if (date > f.date) { f.date = date; f.title = ev.title; }
      }
    }
  }
  const list = Object.values(found);
  list.sort((a, b) => b.date.localeCompare(a.date) || a.name.localeCompare(b.name));
  return { list, ignored: ign, days: MEETING_DAYS, problems, checked: checkedLine(cal) };
}

/* ---- Recent Meetings ---- */
async function radarIndex(env) {
  const byEmail = {}, byName = {}, byDomain = {}, byId = {};
  const add = (c, archived) => {
    const o = { id: c.ID || '', name: c.Name || '', company: c.Company || '', type: archived ? 'Archived' : (c.Type || ''), tier: c.Tier || '', linkedin: c.LinkedIn || '' };
    if (o.id) byId[o.id] = o;
    const e = String(c.Email || '').toLowerCase().trim();
    if (e && !byEmail[e]) byEmail[e] = o;
    nameKeys(c.Name).forEach(k => { if (!byName[k]) byName[k] = o; });
    const d = domainOf(e);
    if (d && !FREE_MAIL.includes(d) && !archived) {
      const x = byDomain[d] = byDomain[d] || { company: o.company, clients: 0, prospects: 0 };
      if (o.type === 'Client') x.clients++;
      if (o.type === 'Prospect') x.prospects++;
    }
  };
  (await readTab(env, CONTACTS)).forEach(c => add(c, false));
  (await readTab(env, ARCHIVE)).forEach(c => add(c, true));
  return { byEmail, byName, byDomain, byId };
}

function guestStatus(email, name, idx, ign) {
  const d = domainOf(email);
  let hit = idx.byEmail[email] || null;
  if (!hit) nameKeys(name).some(k => { hit = idx.byName[k] || null; return !!hit; });
  const g = { name, email, company: '', status: 'new', id: '', tier: '' };
  if (ign.emails.includes(email) || ign.domains.includes(d)) {
    g.status = 'ignored';
    if (hit) { g.name = hit.name || name; g.company = hit.company; } else if (!FREE_MAIL.includes(d)) g.company = companyFromDomain(d);
    return g;
  }
  if (hit) {
    g.name = hit.name || name; g.company = hit.company; g.id = hit.id; g.tier = hit.tier;
    g.status = hit.type === 'Client' ? 'client' : hit.type === 'Prospect' ? 'prospect' : hit.type === 'Archived' ? 'archived' : 'tosort';
    return g;
  }
  if (FREE_MAIL.includes(d)) { g.status = 'free'; return g; }
  const co = idx.byDomain[d];
  g.company = (co && co.company) || companyFromDomain(d);
  if (co && co.clients) g.status = 'clientco';
  else if (co && co.prospects) g.status = 'prospectco';
  return g;
}

function autoKind(title, guests) {
  if (LP_WORDS.test(title)) return 'lp';
  if (!guests.length) return 'internal';
  const hasS = s => guests.some(g => s.includes(g.status));
  if (hasS(['prospect', 'prospectco'])) return 'prospect';
  if (hasS(['client', 'clientco'])) return PROJECT_WORDS.test(title) ? 'project' : 'client';
  if (hasS(['new'])) return 'prospect';
  return 'other';
}
function kindWithMark(auto, mark, guests) {
  if (auto === 'lp' || auto === 'internal' || !mark) return auto;
  if (mark === 'project') return 'project';
  if (mark === 'lead') return 'prospect';
  if (mark === 'notlead') return guests.some(g => g.status === 'client' || g.status === 'clientco') ? 'client' : 'other';
  return auto;
}

export async function week(env, force) {
  const { people, cal } = await calendars(env, force);
  const mon = lastMonday(), weeks = [mon, addDays(mon, 7), addDays(mon, 14)], days = {};
  weeks.forEach(w => { for (let i = 0; i < 5; i++) days[addDays(w, i)] = true; });
  const out = { weeks, today: today(), events: [], problems: [], checked: checkedLine(cal) };
  if (!people.length) { out.problems.push('Nobody has Calendar switched on in People.'); return out; }
  const idx = await radarIndex(env), ign = await getIgnore(env), marks = await readMarks(env), found = {};
  const byId = Object.fromEntries((cal.people || []).map(p => [p.id, p]));
  const rank = { client: 0, prospect: 0, clientco: 1, prospectco: 1, tosort: 2, new: 2, archived: 3, ignored: 3, free: 4 };
  for (const p of people) {
    const c = byId[p.id];
    if (!c) continue;
    if (c.problem) { out.problems.push(c.problem); continue; }
    for (const ev of c.events || []) {
      if (ev.allDay || ev.declined) continue;
      const st = new Date(ev.start), date = ymdLondon(st);
      if (!days[date]) continue;
      const time = hmLondon(st);
      const key = ev.id + '|' + date + 'T' + time;
      if (found[key]) { if (!found[key].who.includes(p.id)) found[key].who.push(p.id); continue; }
      const all = ev.guests || [];
      if (all.length > MAX_GUESTS_PER_EVENT) continue;
      const ext = []; let ours = 0;
      for (const g of all) {
        const email = String(g.email || '').toLowerCase().trim();
        if (!email || isAutomated(email)) continue;
        if (OWN_DOMAINS.includes(domainOf(email))) { ours++; continue; }
        if (g.no) continue;
        let name = String(g.name || '').trim();
        if (!name || name.includes('@')) name = nameFromEmail(email);
        ext.push(guestStatus(email, flipComma(name), idx, ign));
      }
      if (!ext.length && ours < 2) continue;
      const title = String(ev.title || '(No title)');
      const m = marks[ev.id] || null;
      const auto = autoKind(title, ext);
      const lead = ext.slice().sort((x, y) => rank[x.status] - rank[y.status])[0];
      found[key] = {
        key, id: ev.id, date, start: time, end: hmLondon(new Date(ev.end)),
        title, who: [p.id], auto, mark: m ? m.mark : '', markBy: m ? m.by : '',
        kind: kindWithMark(auto, m ? m.mark : '', ext),
        company: lead ? (lead.company || (lead.status === 'free' ? lead.name : '')) : '',
        guests: ext
      };
    }
  }
  out.events = Object.values(found);
  out.events.sort((a, b) => (a.date + a.start).localeCompare(b.date + b.start) || a.title.localeCompare(b.title));
  return out;
}

/* ---- LinkedIn: everyone from outside I met in the last 14 days, and whether I have connected with them ---- */
export async function linkedin(env, me, force) {
  const { people, cal } = await calendars(env, force);
  const out = { list: [], days: MEETING_DAYS, today: today(), problems: [], checked: checkedLine(cal) };
  if (!people.some(p => p.id === me.id)) {
    out.problems.push('Your calendar is not switched on yet. An admin can switch Calendar on for you in Admin > People.');
    return out;
  }
  const mine = (cal.people || []).find(p => p.id === me.id);
  if (!mine) return out;
  if (mine.problem) { out.problems.push(mine.problem); return out; }
  const idx = await radarIndex(env), ign = await getIgnore(env), marks = await readLinkedin(env, me);
  const first = addDays(today(), -MEETING_DAYS), now = Date.now(), found = {};
  for (const ev of mine.events || []) {
    if (ev.allDay || ev.declined) continue;
    const st = Date.parse(ev.start), date = ymdLondon(new Date(st)), all = ev.guests || [];
    if (st > now || date < first || all.length > MAX_GUESTS_PER_EVENT) continue;
    for (const x of all) {
      const email = String(x.email || '').toLowerCase().trim();
      if (x.no || !email || isAutomated(email) || OWN_DOMAINS.includes(domainOf(email))) continue;
      let name = String(x.name || '').trim();
      if (!name || name.includes('@')) name = nameFromEmail(email);
      const g = guestStatus(email, flipComma(name), idx, ign);
      if (g.status === 'ignored') continue;
      const key = g.id || email, f = found[key];
      if (f) { if (date > f.date) { f.date = date; f.title = String(ev.title || ''); } continue; }
      const hit = g.id ? idx.byId[g.id] : null, m = marks[g.id] || marks[email] || null;
      found[key] = {
        key, id: g.id, email, name: g.name, company: g.company, status: g.status, linkedin: (hit && hit.linkedin) || '',
        date, title: String(ev.title || ''), mark: m ? m.status : '', markedAt: m ? m.at : ''
      };
    }
  }
  out.list = Object.values(found).sort((a, b) => b.date.localeCompare(a.date) || a.name.localeCompare(b.name));
  return out;
}
