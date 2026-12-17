// Checks a Google sign-in token: Google's signature, our client ID, not expired, a verified Sunday Treat account.
// Same check as BOARD, Arcturus and ST Hub.
const GOOGLE_CERTS = 'https://www.googleapis.com/oauth2/v3/certs';
const GOOGLE_ISSUERS = ['accounts.google.com', 'https://accounts.google.com'];
const enc = new TextEncoder();

export function b64urlEncode(bytes) {
  let s = '';
  const b = bytes instanceof Uint8Array ? bytes : new Uint8Array(bytes);
  for (let i = 0; i < b.length; i++) s += String.fromCharCode(b[i]);
  return btoa(s).replace(/\+/g, '-').replace(/\//g, '_').replace(/=+$/, '');
}
export function b64urlDecode(str) {
  const s = str.replace(/-/g, '+').replace(/_/g, '/') + '==='.slice((str.length + 3) % 4);
  const bin = atob(s);
  const out = new Uint8Array(bin.length);
  for (let i = 0; i < bin.length; i++) out[i] = bin.charCodeAt(i);
  return out;
}
const jsonPart = s => JSON.parse(new TextDecoder().decode(b64urlDecode(s)));

// Google's public keys change every few days. Keep them in memory for an hour.
let certCache = { at: 0, keys: null };
async function googleKeys(fetchImpl, force) {
  if (!force && certCache.keys && Date.now() - certCache.at < 3600e3) return certCache.keys;
  const r = await fetchImpl(GOOGLE_CERTS);
  if (!r.ok) throw new Error('Could not fetch Google keys (' + r.status + ')');
  const j = await r.json();
  certCache = { at: Date.now(), keys: j.keys || [] };
  return certCache.keys;
}
export function _resetCertCache() { certCache = { at: 0, keys: null }; }

/** Returns { email, name, picture } or throws an Error with a plain-English message. */
export async function verifyGoogleToken(token, { clientId, domain, fetchImpl = fetch, now = Date.now() }) {
  if (!clientId) throw new Error('Google sign-in is not set up yet (GOOGLE_CLIENT_ID missing).');
  const parts = String(token || '').split('.');
  if (parts.length !== 3) throw new Error('That sign-in token is not valid.');
  let header, claims;
  try { header = jsonPart(parts[0]); claims = jsonPart(parts[1]); } catch { throw new Error('That sign-in token is not valid.'); }
  if (header.alg !== 'RS256' || !header.kid) throw new Error('That sign-in token is not valid.');

  let keys = await googleKeys(fetchImpl, false);
  let jwk = keys.find(k => k.kid === header.kid);
  if (!jwk) { keys = await googleKeys(fetchImpl, true); jwk = keys.find(k => k.kid === header.kid); }
  if (!jwk) throw new Error('That sign-in token is not valid.');

  const key = await crypto.subtle.importKey('jwk', { kty: jwk.kty, n: jwk.n, e: jwk.e, alg: 'RS256', ext: true },
    { name: 'RSASSA-PKCS1-v1_5', hash: 'SHA-256' }, false, ['verify']);
  const ok = await crypto.subtle.verify('RSASSA-PKCS1-v1_5', key, b64urlDecode(parts[2]), enc.encode(parts[0] + '.' + parts[1]));
  if (!ok) throw new Error('That sign-in token is not valid.');

  const t = Math.floor(now / 1000);
  if (!GOOGLE_ISSUERS.includes(claims.iss)) throw new Error('That sign-in token is not from Google.');
  const aud = Array.isArray(claims.aud) ? claims.aud : [claims.aud];
  if (!aud.includes(clientId)) throw new Error('That sign-in token was made for a different app.');
  if (!claims.exp || claims.exp < t - 60) throw new Error('That sign-in has expired. Please try again.');
  if (claims.iat && claims.iat > t + 300) throw new Error('That sign-in token is not valid.');
  const email = String(claims.email || '').toLowerCase();
  if (!email || claims.email_verified !== true && claims.email_verified !== 'true') throw new Error('Your Google account email is not verified.');
  const dom = String(domain || '').toLowerCase();
  if (dom && (claims.hd !== dom || !email.endsWith('@' + dom))) throw new Error(`Use your ${dom} Google account to sign in to Client Radar.`);
  return { email, name: String(claims.name || email.split('@')[0]), picture: String(claims.picture || '') };
}
