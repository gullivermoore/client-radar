// Talking to the Sheet's script (Code.gs 3.0.0), which stays as a helper for what only Google can do.
// Both sides hold the same key: HELPER_KEY here (a Worker secret, or made in Admin and kept in the database)
// and the Script Property HELPER_KEY in the Sheet. The Sheet's script also calls back into /api/helper with it.
import { getMeta } from './db.js';

export async function helperKey(env) {
  return String(env.HELPER_KEY || await getMeta(env, 'helper_key', '') || '');
}

export async function callSheet(env, action, params = {}, timeoutMs = 60000) {
  const url = String(env.SHEET_URL || '');
  if (!url) throw new Error('SHEET_URL is not set on this Worker');
  const key = await helperKey(env);
  if (!key) throw new Error('the Sheet is not connected yet (Admin > Connect the Sheet)');
  // Apps Script answers a POST with a redirect to a one-off address that holds the answer; fetch follows it.
  const res = await fetch(url, {
    method: 'POST', redirect: 'follow',
    headers: { 'Content-Type': 'text/plain;charset=utf-8' },
    body: JSON.stringify(Object.assign({ action, key }, params)),
    signal: AbortSignal.timeout(timeoutMs)
  });
  const text = await res.text();
  let j;
  try { j = JSON.parse(text); } catch (e) { throw new Error('the Sheet answered ' + res.status + ' with something that is not JSON (is Code.gs 3.0.0 deployed?)'); }
  if (!j.ok) throw new Error(j.error === 'AUTH' ? 'the Sheet did not accept the key (check HELPER_KEY in its Script Properties, and that Code.gs 3.0.0 is deployed)' : String(j.error || 'the Sheet said no'));
  return j.data;
}
