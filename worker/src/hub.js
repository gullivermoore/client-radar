// ST Hub decides who may use Client Radar (Hub 0.9.0 "guest list"), the same way as BOARD (st-hub board-app/src/hub.js).
// Client Radar keeps its own Google sign-in and its own People list. Once HUB_URL and a key are set, it also asks
// ST Hub about each person: at sign-in, and again every few minutes while they use it. The key is HUB_KEY, a Worker
// secret (since 3.0.1, like every other app). Without a key nothing here runs.
// If the Hub cannot be reached, the last answer for that person is used, or they are let in if there is none,
// so a Hub outage never locks the team out.
import { getMeta, setMeta } from './db.js';

const memo = new Map();
const TIMEOUT_MS = 3000;

async function hubKey(env) { return String(env.HUB_KEY || ''); }   // 3.0.1: a Worker secret only, like every other app
export async function hubOn(env) { return !!(env.HUB_URL && await hubKey(env)); }

export async function hubAllows(env, email, { force = false, now = Date.now() } = {}) {
  const key = await hubKey(env);
  if (!env.HUB_URL || !key) return { ok: true, from: 'off' };
  const e = String(email || '').trim().toLowerCase();
  const m = memo.get(e);
  if (!force && m && now - m.at < m.fresh) return { ...m, from: 'memo' };
  try {
    const res = await fetch(String(env.HUB_URL).replace(/\/+$/, '') + '/api/access/check', {
      method: 'POST', headers: { 'Content-Type': 'application/json', Authorization: 'Bearer ' + key },
      body: JSON.stringify({ email: e }), signal: AbortSignal.timeout(TIMEOUT_MS)
    });
    const j = await res.json().catch(() => null);
    if (!res.ok || !j || !j.ok) throw new Error('ST Hub answered ' + res.status + (j && j.error ? ': ' + j.error : ''));
    const a = { ok: !!j.allowed, reason: j.reason || '', at: now, fresh: Math.max(30, Number(j.recheck_s) || 300) * 1000 };
    memo.set(e, a);
    await setMeta(env, 'hub:' + e, JSON.stringify({ ok: a.ok, at: now, reason: a.reason }));
    return { ...a, from: 'hub' };
  } catch (err) {
    console.error('ST Hub check failed, using the last answer:', err && err.message || err);
    let saved = null;
    try { saved = JSON.parse(await getMeta(env, 'hub:' + e, '')); } catch (x) {}
    const a = saved ? { ok: !!saved.ok, reason: saved.reason || '', from: 'saved' } : { ok: true, reason: 'ST Hub could not be reached', from: 'fallback' };
    memo.set(e, { ok: a.ok, reason: a.reason, at: now, fresh: 60e3 });
    return a;
  }
}

export const REFUSED = 'ST Hub has Client Radar switched off for you. If you think that is wrong, speak to Gully or Oli.';
