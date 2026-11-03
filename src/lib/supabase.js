import { HttpError } from './http.js';

const TOKEN_CACHE_MS = 60_000;
const TOKEN_CACHE_MAX = 500;
const tokenCache = new Map();

function serviceHeaders(env) {
  const key = env.SUPABASE_SERVICE_KEY;
  const headers = { apikey: key, 'content-type': 'application/json' };
  // Legacy service_role keys are JWTs and also go in Authorization; new sb_secret_ keys do not.
  if (!key.startsWith('sb_secret_')) headers.authorization = `Bearer ${key}`;
  return headers;
}

export function clearTokenCache() {
  tokenCache.clear();
}

export const EXTENSION_TOKEN_PREFIX = 'cc_ext_';

export function bearerToken(request) {
  const header = request.headers.get('authorization') || '';
  const match = header.match(/^Bearer\s+(.+)$/i);
  return match ? match[1].trim() : '';
}

export function forgetToken(token) {
  tokenCache.delete(token);
}

export async function sha256Hex(text) {
  const digest = await crypto.subtle.digest('SHA-256', new TextEncoder().encode(text));
  return [...new Uint8Array(digest)].map((byte) => byte.toString(16).padStart(2, '0')).join('');
}

export function newExtensionToken() {
  const bytes = crypto.getRandomValues(new Uint8Array(32));
  let text = '';
  bytes.forEach((byte) => {
    text += String.fromCharCode(byte);
  });
  return EXTENSION_TOKEN_PREFIX + btoa(text).replace(/\+/g, '-').replace(/\//g, '_').replace(/=+$/, '');
}

function remember(token, user) {
  if (tokenCache.size >= TOKEN_CACHE_MAX) tokenCache.delete(tokenCache.keys().next().value);
  tokenCache.set(token, { user, expires: Date.now() + TOKEN_CACHE_MS });
  return user;
}

// Accepts either a website sign-in (Supabase token) or a linked Chrome extension token.
export async function requireUser(request, env) {
  const token = bearerToken(request);
  if (!token) throw new HttpError(401, 'not_signed_in', 'Sign in to continue.');

  const cached = tokenCache.get(token);
  if (cached && cached.expires > Date.now()) return cached.user;

  if (token.startsWith(EXTENSION_TOKEN_PREFIX)) {
    const result = await rpc(env, 'get_extension_user', { p_hash: await sha256Hex(token) });
    if (!result?.ok) {
      throw new HttpError(401, 'not_signed_in', 'The extension is signed out. Click Sign in in the CallCue extension.');
    }
    return remember(token, { id: result.user_id, email: result.email || '', viaExtension: true });
  }

  const response = await fetch(`${env.SUPABASE_URL}/auth/v1/user`, {
    headers: { apikey: env.SUPABASE_ANON_KEY, authorization: `Bearer ${token}` }
  });
  if (!response.ok) throw new HttpError(401, 'not_signed_in', 'Your sign-in has expired. Sign in again.');
  const data = await response.json();
  if (!data?.id) throw new HttpError(401, 'not_signed_in', 'Sign in to continue.');
  return remember(token, { id: data.id, email: data.email || '' });
}

export async function rpc(env, fn, args) {
  const response = await fetch(`${env.SUPABASE_URL}/rest/v1/rpc/${fn}`, {
    method: 'POST',
    headers: serviceHeaders(env),
    body: JSON.stringify(args)
  });
  if (!response.ok) {
    const detail = await response.text().catch(() => '');
    console.error(`Database call ${fn} failed`, response.status, detail);
    throw new HttpError(502, 'database_error', 'Could not reach the database. Try again in a moment.');
  }
  return response.json();
}

export async function deleteAuthUser(env, userId) {
  const response = await fetch(`${env.SUPABASE_URL}/auth/v1/admin/users/${userId}`, {
    method: 'DELETE',
    headers: serviceHeaders(env)
  });
  if (!response.ok && response.status !== 404) {
    console.error('Account deletion failed', response.status, await response.text().catch(() => ''));
    throw new HttpError(502, 'database_error', 'Could not delete the account. Try again in a moment.');
  }
}
