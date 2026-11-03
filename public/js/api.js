// Talks to our server and handles Google sign-in through Supabase directly (no third-party script).
const SESSION_KEY = 'callcue.session';
const VERIFIER_KEY = 'callcue.pkce';

let config = null;
let session = null;
let onChange = () => {};
let refreshTimer = null;
let refreshing = null;

export class ApiError extends Error {
  constructor(status, code, message) {
    super(message);
    this.status = status;
    this.code = code;
  }
}

function base64Url(bytes) {
  let text = '';
  bytes.forEach((byte) => {
    text += String.fromCharCode(byte);
  });
  return btoa(text).replace(/\+/g, '-').replace(/\//g, '_').replace(/=+$/, '');
}

async function codeChallenge(verifier) {
  const digest = await crypto.subtle.digest('SHA-256', new TextEncoder().encode(verifier));
  return base64Url(new Uint8Array(digest));
}

function storeGet(key) {
  try {
    return localStorage.getItem(key);
  } catch {
    return null;
  }
}

function storeSet(key, value) {
  try {
    if (value === null) localStorage.removeItem(key);
    else localStorage.setItem(key, value);
  } catch {
    // Storage blocked; sign-in still works for this page load.
  }
}

function saveSession(next) {
  session = next;
  storeSet(SESSION_KEY, next ? JSON.stringify(next) : null);
  clearTimeout(refreshTimer);
  if (next) {
    const wait = Math.max(5000, next.expiresAt - Date.now() - 60000);
    refreshTimer = setTimeout(() => refreshSession(), wait);
  }
}

function signedOut() {
  const was = Boolean(session);
  saveSession(null);
  if (was) onChange(false);
}

async function tokenRequest(grantType, body) {
  const response = await fetch(`${config.supabaseUrl}/auth/v1/token?grant_type=${grantType}`, {
    method: 'POST',
    headers: { apikey: config.supabaseAnonKey, 'content-type': 'application/json' },
    body: JSON.stringify(body)
  });
  if (!response.ok) {
    let message = '';
    try {
      const data = await response.json();
      message = data.error_description || data.msg || data.message || '';
    } catch {
      message = '';
    }
    throw new Error(message ? `Sign-in failed: ${message}` : 'Sign-in failed. Press Continue with Google again.');
  }
  const data = await response.json();
  return {
    accessToken: data.access_token,
    refreshToken: data.refresh_token,
    expiresAt: Date.now() + (Number(data.expires_in) || 3600) * 1000
  };
}

function refreshSession() {
  if (!session?.refreshToken) return Promise.resolve(false);
  if (!refreshing) {
    refreshing = tokenRequest('refresh_token', { refresh_token: session.refreshToken })
      .then((next) => {
        saveSession(next);
        return true;
      })
      .catch(() => {
        signedOut();
        return false;
      })
      .finally(() => {
        refreshing = null;
      });
  }
  return refreshing;
}

export async function initApi(onSignedInChange) {
  onChange = onSignedInChange;
  const response = await fetch('/api/config', { cache: 'no-store' });
  if (!response.ok) throw new Error('Could not load the app settings. Refresh the page.');
  config = await response.json();

  // Coming back from Google: the URL carries ?code=... or an error.
  const params = new URLSearchParams(location.search);
  const code = params.get('code');
  const error = params.get('error_description') || params.get('error');
  if (code || error) {
    ['code', 'error', 'error_code', 'error_description'].forEach((name) => params.delete(name));
    const rest = params.toString();
    history.replaceState(null, '', `${location.pathname}${rest ? `?${rest}` : ''}`);
  }
  if (error) throw new Error(`Google sign-in did not finish: ${error}`);
  if (code) {
    const verifier = storeGet(VERIFIER_KEY);
    storeSet(VERIFIER_KEY, null);
    if (!verifier) throw new Error('That sign-in link expired. Press Continue with Google again.');
    saveSession(await tokenRequest('pkce', { auth_code: code, code_verifier: verifier }));
    return true;
  }

  let stored = null;
  try {
    stored = JSON.parse(storeGet(SESSION_KEY) || 'null');
  } catch {
    stored = null;
  }
  if (!stored?.refreshToken) return false;
  session = stored;
  if (stored.expiresAt - Date.now() < 60000) return refreshSession();
  saveSession(stored);
  return true;
}

export async function signInWithGoogle() {
  const verifier = base64Url(crypto.getRandomValues(new Uint8Array(32)));
  storeSet(VERIFIER_KEY, verifier);
  const params = new URLSearchParams({
    provider: 'google',
    redirect_to: `${location.origin}/app.html`,
    code_challenge: await codeChallenge(verifier),
    code_challenge_method: 's256'
  });
  location.assign(`${config.supabaseUrl}/auth/v1/authorize?${params}`);
}

export async function signOut() {
  const token = session?.accessToken;
  signedOut();
  if (token) {
    fetch(`${config.supabaseUrl}/auth/v1/logout`, {
      method: 'POST',
      headers: { apikey: config.supabaseAnonKey, authorization: `Bearer ${token}` }
    }).catch(() => {});
  }
}

async function send(path, { method, json, body, headers, signal, keepalive }) {
  if (session && session.expiresAt - Date.now() < 60000) await refreshSession();
  const finalHeaders = { ...headers };
  if (session) finalHeaders.authorization = `Bearer ${session.accessToken}`;
  let payload = body;
  if (json !== undefined) {
    finalHeaders['content-type'] = 'application/json';
    payload = JSON.stringify(json);
  }
  return fetch(path, { method, headers: finalHeaders, body: payload, signal, keepalive });
}

export async function apiFetch(path, { method = 'GET', json, body, headers = {}, signal, keepalive } = {}) {
  let response;
  try {
    response = await send(path, { method, json, body, headers, signal, keepalive });
    if (response.status === 401 && session && (await refreshSession())) {
      response = await send(path, { method, json, body, headers, signal, keepalive });
    }
  } catch (err) {
    if (err.name === 'AbortError') throw err;
    throw new ApiError(0, 'offline', 'No connection. Check your internet and try again.');
  }

  if (!response.ok) {
    let detail = null;
    try {
      detail = (await response.json()).error;
    } catch {
      detail = null;
    }
    throw new ApiError(response.status, detail?.code || 'error', detail?.message || 'Something went wrong. Try again.');
  }
  return response;
}

export async function getJson(path, options) {
  const response = await apiFetch(path, options);
  return response.json();
}

// Best-effort request that still goes out while the page is closing.
export function sendOnExit(path) {
  if (!session) return;
  fetch(path, { method: 'POST', keepalive: true, headers: { authorization: `Bearer ${session.accessToken}` } }).catch(() => {});
}
