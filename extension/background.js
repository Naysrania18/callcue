import { SITE_URL } from './config.js';

const CALL_URLS = [
  /^https:\/\/meet\.google\.com\/[a-z]{3}-[a-z]{4}-[a-z]{3}/,
  /^https:\/\/teams\.microsoft\.com\//,
  /^https:\/\/teams\.live\.com\//,
  /^https:\/\/([a-z0-9-]+\.)*teams\.cloud\.microsoft\//
];
const OFFSCREEN_URL = 'offscreen.html';
const SITE_ORIGIN = new URL(SITE_URL).origin;

let creatingOffscreen = null;

class ApiError extends Error {
  constructor(status, code, message) {
    super(message);
    this.status = status;
    this.code = code;
  }
}

/* ---------- Storage ---------- */

async function getToken() {
  const { token } = await chrome.storage.local.get('token');
  return token || null;
}

async function getLive() {
  const { live } = await chrome.storage.session.get('live');
  return live || null;
}

async function setLive(live) {
  await chrome.storage.session.set({ live });
}

/* ---------- CallCue server ---------- */

async function api(path, { method = 'GET', json } = {}) {
  const token = await getToken();
  if (!token) throw new ApiError(401, 'not_linked', 'Sign in to CallCue first.');
  const headers = { authorization: `Bearer ${token}` };
  if (json !== undefined) headers['content-type'] = 'application/json';

  let response;
  try {
    response = await fetch(`${SITE_URL}${path}`, {
      method,
      headers,
      body: json !== undefined ? JSON.stringify(json) : undefined
    });
  } catch {
    throw new ApiError(0, 'offline', 'Could not reach CallCue. Check your internet connection.');
  }

  if (response.status === 401) await chrome.storage.local.remove('token');
  if (!response.ok) {
    let detail = null;
    try {
      detail = (await response.json()).error;
    } catch {
      detail = null;
    }
    throw new ApiError(response.status, detail?.code || 'error', detail?.message || 'Something went wrong. Try again.');
  }
  return response.json();
}

/* ---------- Call tab ---------- */

async function sendToTab(tabId, payload) {
  try {
    await chrome.tabs.sendMessage(tabId, { type: 'callcue', payload });
  } catch {
    // Tab closed or overlay not loaded yet.
  }
}

async function ensureOverlay(tabId) {
  try {
    const reply = await chrome.tabs.sendMessage(tabId, { type: 'callcue-ping' });
    if (reply?.ok) return;
  } catch {
    // Not injected yet (the tab was open before the extension was installed).
  }
  await chrome.scripting.executeScript({ target: { tabId }, files: ['overlay.js'] });
}

/* ---------- Offscreen audio document ---------- */

async function hasOffscreen() {
  const contexts = await chrome.runtime.getContexts({
    contextTypes: ['OFFSCREEN_DOCUMENT'],
    documentUrls: [chrome.runtime.getURL(OFFSCREEN_URL)]
  });
  return contexts.length > 0;
}

async function ensureOffscreen() {
  if (await hasOffscreen()) return;
  if (!creatingOffscreen) {
    creatingOffscreen = chrome.offscreen
      .createDocument({
        url: OFFSCREEN_URL,
        reasons: ['USER_MEDIA'],
        justification: 'Capture the call tab audio for live transcription.'
      })
      .finally(() => {
        creatingOffscreen = null;
      });
  }
  await creatingOffscreen;
}

async function closeOffscreen() {
  if (await hasOffscreen()) await chrome.offscreen.closeDocument();
}

/* ---------- Start and stop ---------- */

async function start(tabId) {
  const tab = await chrome.tabs.get(tabId);
  if (!CALL_URLS.some((pattern) => pattern.test(tab.url || ''))) {
    throw new ApiError(400, 'not_a_call', 'Open your Google Meet or Teams call in this tab, then press Start.');
  }
  if (await getLive()) await stop('restart');

  const token = await getToken();
  if (!token) throw new ApiError(401, 'not_linked', 'Sign in to CallCue first.');

  await ensureOverlay(tabId);
  const session = await api('/api/sessions', { method: 'POST' });

  try {
    const streamId = await chrome.tabCapture.getMediaStreamId({ targetTabId: tabId });
    await ensureOffscreen();
    const result = await chrome.runtime.sendMessage({
      target: 'offscreen',
      type: 'start',
      streamId,
      sessionId: session.sessionId,
      siteUrl: SITE_URL,
      token
    });
    if (!result?.ok) throw new Error(result?.error || 'Could not hear the call tab.');
  } catch (err) {
    await closeOffscreen().catch(() => {});
    await api(`/api/sessions/${session.sessionId}/end`, { method: 'POST' }).catch(() => {});
    throw new ApiError(500, 'capture_failed', err.message || 'Could not hear the call tab.');
  }

  const live = { tabId, sessionId: session.sessionId, kind: session.kind, expiresAt: session.expiresAt };
  await setLive(live);
  await sendToTab(tabId, { event: 'start', expiresAt: session.expiresAt, kind: session.kind });
  return { ok: true, live };
}

const END_MESSAGES = {
  user: 'Session ended.',
  restart: 'Session restarted.',
  stopped: 'The call tab stopped sharing, so the session ended.',
  closed: 'The call tab was closed.',
  expired: 'Time is up for this session.',
  ended: 'This session was ended, possibly from another device.',
  not_found: 'This session could not be found.',
  limit: 'This session reached its usage limit.'
};

async function stop(reason = 'user') {
  const live = await getLive();
  try {
    await chrome.runtime.sendMessage({ target: 'offscreen', type: 'stop' });
  } catch {
    // Offscreen document already gone.
  }
  await closeOffscreen().catch(() => {});
  await setLive(null);
  if (!live) return { ok: true, refunded: false };

  let refunded = false;
  try {
    refunded = Boolean((await api(`/api/sessions/${live.sessionId}/end`, { method: 'POST' })).refunded);
  } catch {
    refunded = false;
  }
  let text = END_MESSAGES[reason] || END_MESSAGES.user;
  if (refunded) text += ' You got no answers, so it went back to your account.';
  await sendToTab(live.tabId, { event: 'stopped', text });
  return { ok: true, refunded };
}

/* ---------- Messages ---------- */

function errorReply(err) {
  return { ok: false, code: err.code || 'error', error: err.message || 'Something went wrong.' };
}

const handlers = {
  async status() {
    const linked = Boolean(await getToken());
    const live = await getLive();
    if (!linked) return { ok: true, linked: false, live };
    try {
      const me = await api('/api/me');
      return { ok: true, linked: true, live, me };
    } catch (err) {
      return { ok: true, linked: Boolean(await getToken()), live, error: err.message };
    }
  },

  start: (message) => start(message.tabId),
  stop: () => stop('user'),

  async 'store-token'(message, sender) {
    // Only the CallCue website may link the extension.
    if (!sender.url || new URL(sender.url).origin !== SITE_ORIGIN) return { ok: false, error: 'Wrong website.' };
    if (typeof message.token !== 'string' || !message.token.startsWith('cc_ext_')) return { ok: false, error: 'Bad token.' };
    await chrome.storage.local.set({ token: message.token });
    return { ok: true };
  },

  async 'sign-out'() {
    if (await getLive()) await stop('user');
    await api('/api/extension/unlink', { method: 'POST' }).catch(() => {});
    await chrome.storage.local.remove('token');
    return { ok: true };
  },

  async 'open-site'(message) {
    const path = typeof message.path === 'string' && message.path.startsWith('/') ? message.path : '/app.html';
    await chrome.tabs.create({ url: `${SITE_URL}${path}` });
    return { ok: true };
  },

  async 'to-tab'(message) {
    const live = await getLive();
    if (live) await sendToTab(live.tabId, message.payload);
    return { ok: true };
  },

  'session-ended': (message) => stop(message.reason || 'ended'),
  'capture-ended': () => stop('stopped')
};

chrome.runtime.onMessage.addListener((message, sender, sendResponse) => {
  if (message?.target !== 'background') return false;
  const handler = handlers[message.type];
  if (!handler) return false;
  Promise.resolve()
    .then(() => handler(message, sender))
    .then(sendResponse)
    .catch((err) => sendResponse(errorReply(err)));
  return true;
});

chrome.tabs.onRemoved.addListener(async (tabId) => {
  const live = await getLive();
  if (live?.tabId === tabId) await stop('closed');
});

chrome.runtime.onStartup.addListener(() => {
  setLive(null);
});
