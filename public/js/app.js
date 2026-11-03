import { initApi, signInWithGoogle, signOut, apiFetch, getJson, sendOnExit, ApiError } from './api.js';
import { CallListener, captureCallTab, captureSupported, NoAudioError } from './audio.js';

const MAX_HISTORY = 4;
const CONTEXT_LINES = 12;
const SESSION_END_CODES = new Set(['ended', 'expired', 'not_found', 'limit']);
const STATUS_TEXT = {
  listening: 'Listening',
  hearing: 'Hearing speech',
  thinking: 'Thinking',
  answering: 'Answering',
  error: 'Connection problem'
};

const LINK_FLAG = 'callcue.linkExtension';
const MODE_KEY = 'callcue.mode';
const SKIP_SETUP_KEY = 'callcue.setupSkipped';
const STATE_PATTERN = /^[A-Za-z0-9_-]{16,128}$/;

const $ = (id) => document.getElementById(id);
let profile = null;
let live = null;
let cueSize = 19;
let toastTimer = null;

/* ---------- Basics ---------- */

function showView(name) {
  document.querySelectorAll('[data-view]').forEach((section) => {
    section.hidden = section.dataset.view !== name;
  });
  $('signOut').hidden = ['loading', 'login'].includes(name);
  window.scrollTo(0, 0);
}

function toast(message, ms = 4000) {
  const el = $('toast');
  el.textContent = message;
  el.hidden = false;
  clearTimeout(toastTimer);
  toastTimer = setTimeout(() => {
    el.hidden = true;
  }, ms);
}

function busy(button, isBusy, label) {
  if (isBusy) {
    button.dataset.label = button.textContent;
    button.textContent = label;
    button.disabled = true;
  } else {
    button.textContent = button.dataset.label || button.textContent;
    button.disabled = false;
  }
}

/* ---------- Profile and home ---------- */

// "About you" is optional, so remember that this browser already passed the setup screen.
function setupSkipped() {
  try {
    return localStorage.getItem(SKIP_SETUP_KEY) === '1';
  } catch {
    return false;
  }
}

function rememberSetupDone() {
  try {
    localStorage.setItem(SKIP_SETUP_KEY, '1');
  } catch {
    // Without storage the setup screen simply shows again next time.
  }
}

function selectedMode() {
  return document.querySelector('input[name="mode"]:checked')?.value === 'interview' ? 'interview' : 'meeting';
}

function restoreMode() {
  let saved = null;
  try {
    saved = localStorage.getItem(MODE_KEY);
  } catch {
    // Meeting stays selected.
  }
  const input = document.querySelector(`input[name="mode"][value="${saved === 'interview' ? 'interview' : 'meeting'}"]`);
  if (input) input.checked = true;
}

async function loadProfile() {
  profile = await getJson('/api/me');
  return profile;
}

function route() {
  if (!profile) return showView('login');
  if (!profile.cv.trim() && !profile.jobDescription.trim() && !setupSkipped()) return openSetup();
  renderHome();
  showView('home');
}

function renderHome() {
  const first = (profile.email.split('@')[0] || '').split(/[._+\-0-9]/)[0];
  const name = first ? first[0].toUpperCase() + first.slice(1) : '';
  $('homeTitle').textContent = name ? `Ready when you are, ${name}` : 'Ready when you are';

  const start = $('startButton');
  if (profile.freeInterviewAvailable) {
    $('balanceCount').textContent = '1';
    $('balanceTitle').textContent = 'Free session';
    $('balanceText').textContent = 'Up to 30 minutes, on us.';
    start.textContent = 'Start free session';
    start.disabled = false;
  } else if (profile.credits > 0) {
    $('balanceCount').textContent = String(profile.credits);
    $('balanceTitle').textContent = profile.credits === 1 ? '1 session left' : `${profile.credits} sessions left`;
    $('balanceText').textContent = 'Each one lasts up to 60 minutes.';
    start.textContent = 'Start session';
    start.disabled = false;
  } else {
    $('balanceCount').textContent = '0';
    $('balanceTitle').textContent = 'No sessions left';
    $('balanceText').textContent = 'Buy one below to start.';
    start.textContent = 'Start session';
    start.disabled = true;
  }
  $('buySingle').hidden = !profile.packs.includes('single');
  $('buyPack').hidden = !profile.packs.includes('pack3');
}

/* ---------- Setup ---------- */

function updateCount(input, counter) {
  counter.textContent = `${input.value.length} / ${input.maxLength}`;
}

function setSetupStep(step) {
  $('setupCv').hidden = step !== 1;
  $('setupJob').hidden = step !== 2;
  $('setupBar').style.width = step === 1 ? '50%' : '100%';
  document.querySelector('[data-view="setup"] .progress').setAttribute('aria-valuenow', String(step));
}

function openSetup() {
  $('cvInput').value = profile.cv;
  $('jobInput').value = profile.jobDescription;
  updateCount($('cvInput'), $('cvCount'));
  updateCount($('jobInput'), $('jobCount'));
  setSetupStep(1);
  showView('setup');
  $('cvInput').focus();
}

async function saveProfile() {
  const button = $('jobSave');
  busy(button, true, 'Saving…');
  try {
    rememberSetupDone();
    profile = await getJson('/api/profile', {
      method: 'PUT',
      json: { cv: $('cvInput').value, jobDescription: $('jobInput').value }
    });
    renderHome();
    showView('home');
    toast('Saved. You are ready to start.');
  } catch (err) {
    toast(err.message);
  } finally {
    busy(button, false);
  }
}

/* ---------- Payments ---------- */

async function buy(pack, button) {
  busy(button, true, 'Opening payment…');
  try {
    const { url } = await getJson('/api/checkout', { method: 'POST', json: { pack } });
    location.assign(url);
  } catch (err) {
    toast(err.message);
    busy(button, false);
  }
}

async function waitForPayment() {
  const params = new URLSearchParams(location.search);
  if (!params.has('paid')) return;
  history.replaceState(null, '', '/app.html');
  const before = profile.credits;
  toast('Payment received. Adding your session…', 20000);
  for (let attempt = 0; attempt < 10; attempt += 1) {
    await new Promise((resolve) => setTimeout(resolve, 2000));
    try {
      await loadProfile();
    } catch {
      continue;
    }
    if (profile.credits > before) {
      renderHome();
      toast('Your session is ready.');
      return;
    }
  }
  toast('Your payment is still being confirmed. Refresh this page in a minute.', 8000);
}

/* ---------- Live session ---------- */

function setStatus(state) {
  $('statusDot').className = `dot ${state}`;
  $('statusText').textContent = STATUS_TEXT[state] || state;
}

function cleanLine(line) {
  return line
    .replace(/^([-*•]|\d+[.)])\s*/, '')
    .replace(/\*\*(.+?)\*\*/g, '$1')
    .replace(/__(.+?)__/g, '$1')
    .trim();
}

function buildAnswer(text) {
  const block = document.createElement('div');
  block.className = 'answer';
  let list = null;
  text.split('\n').map((line) => line.trim()).filter(Boolean).forEach((line) => {
    const isBullet = /^([-*•]|\d+[.)])\s+/.test(line);
    const clean = cleanLine(line);
    if (!clean) return;
    if (isBullet) {
      if (!list) {
        list = document.createElement('ul');
        block.append(list);
      }
      const item = document.createElement('li');
      item.textContent = clean;
      list.append(item);
    } else {
      list = null;
      const say = document.createElement('p');
      say.className = 'say';
      say.textContent = clean;
      block.append(say);
    }
  });
  return block;
}

function renderCue() {
  const hasAnswer = Boolean(live.currentText.trim());
  $('cueEmpty').hidden = hasAnswer || live.history.length > 0;
  $('cueCurrent').replaceChildren(hasAnswer ? buildAnswer(live.currentText) : '');
  $('cueHistory').replaceChildren(...live.history.map(buildAnswer));
  $('cueHistory').hidden = live.history.length === 0;
}

function showCueError(message) {
  $('cueError').textContent = message;
  $('cueError').hidden = false;
}

function resetCue() {
  $('cueEmpty').hidden = false;
  $('cueCurrent').replaceChildren();
  $('cueHistory').replaceChildren();
  $('cueHistory').hidden = true;
  $('cueError').hidden = true;
  $('cueHeard').textContent = 'Heard: nothing yet';
  setStatus('listening');
}

function setCueSize(size) {
  cueSize = Math.min(34, Math.max(14, size));
  $('cuePanel').style.setProperty('--cue-size', `${cueSize}px`);
}

function updateTimer() {
  if (!live) return;
  const remaining = Math.max(0, live.expiresAt - Date.now());
  const minutes = Math.floor(remaining / 60000);
  const seconds = Math.floor((remaining % 60000) / 1000);
  $('timer').textContent = `${String(minutes).padStart(2, '0')}:${String(seconds).padStart(2, '0')}`;
  if (remaining <= 0) endSession('expired');
}

function handleLiveError(err) {
  if (!live || live.ending) return;
  if (err instanceof ApiError && SESSION_END_CODES.has(err.code)) {
    endSession(err.code);
    return;
  }
  if (err.name === 'AbortError') return;
  setStatus('error');
  showCueError(err.message);
  setTimeout(() => {
    if (live && !live.ending) setStatus('listening');
  }, 3000);
}

function onSegment(blob, endOfTurn) {
  const session = live;
  if (!session) return;
  session.queue = session.queue.then(async () => {
    if (live !== session || session.ending) return;
    try {
      if (endOfTurn) setStatus('thinking');
      const response = await apiFetch(`/api/sessions/${session.id}/transcribe`, {
        method: 'POST',
        body: blob,
        headers: { 'content-type': blob.type || 'audio/webm' }
      });
      const { text } = await response.json();
      if (live !== session || session.ending) return;
      if (text) {
        session.transcript.push(text);
        $('cueHeard').textContent = `Heard: ${text}`;
        $('cueHeard').title = text;
      }
      if (endOfTurn && session.transcript.length > session.answeredCount) {
        askForAnswer(session);
      } else if (endOfTurn) {
        setStatus('listening');
      }
    } catch (err) {
      handleLiveError(err);
    }
  });
}

async function askForAnswer(session) {
  const latest = session.transcript.slice(session.answeredCount).join(' ');
  const earlier = session.transcript.slice(Math.max(0, session.answeredCount - CONTEXT_LINES), session.answeredCount).join('\n');
  session.answeredCount = session.transcript.length;

  session.abort?.abort();
  const controller = new AbortController();
  session.abort = controller;

  try {
    const response = await apiFetch(`/api/sessions/${session.id}/answer`, {
      method: 'POST',
      json: { latest, earlier, mode: session.mode },
      signal: controller.signal
    });
    const reader = response.body.getReader();
    const decoder = new TextDecoder();
    let text = '';
    while (true) {
      const { value, done } = await reader.read();
      if (done) break;
      const chunk = decoder.decode(value, { stream: true });
      if (!chunk) continue;
      if (!text) {
        if (session.currentText.trim()) {
          session.history.unshift(session.currentText);
          session.history.length = Math.min(session.history.length, MAX_HISTORY);
        }
        $('cueError').hidden = true;
        setStatus('answering');
      }
      text += chunk;
      session.currentText = text;
      renderCue();
    }
  } catch (err) {
    handleLiveError(err);
  } finally {
    if (session.abort === controller) {
      session.abort = null;
      if (live === session && !session.ending) setStatus('listening');
    }
  }
}

async function connectCall() {
  const button = $('connectButton');
  $('connectError').hidden = true;
  let stream;
  try {
    stream = await captureCallTab();
  } catch (err) {
    const message = err instanceof NoAudioError
      ? 'No sound was shared. Press Connect call again, pick your call tab and turn on "Also share tab audio".'
      : err.name === 'NotAllowedError'
        ? 'Sharing was cancelled. Press Connect call and choose your call tab.'
        : 'Could not connect to the call. Use Chrome or Edge on a computer.';
    $('connectError').textContent = message;
    $('connectError').hidden = false;
    return;
  }

  busy(button, true, 'Starting…');
  let session;
  try {
    session = await getJson('/api/sessions', { method: 'POST' });
  } catch (err) {
    stream.getTracks().forEach((track) => track.stop());
    busy(button, false);
    $('connectError').textContent = err.message;
    $('connectError').hidden = false;
    return;
  }
  busy(button, false);

  live = {
    id: session.sessionId,
    kind: session.kind,
    mode: selectedMode(),
    expiresAt: new Date(session.expiresAt).getTime(),
    stream,
    listener: new CallListener({ onSegment, onSpeech: () => setStatus('hearing') }),
    transcript: [],
    answeredCount: 0,
    currentText: '',
    history: [],
    queue: Promise.resolve(),
    abort: null,
    pip: null,
    ending: false,
    timer: null
  };

  stream.getTracks().forEach((track) => track.addEventListener('ended', () => endSession('stopped')));
  await live.listener.start(stream);
  resetCue();
  setCueSize(cueSize);
  showView('live');
  live.timer = setInterval(updateTimer, 1000);
  updateTimer();
}

async function popOut() {
  if (!live) return;
  if (!('documentPictureInPicture' in window)) {
    toast('The pop-out window needs Chrome or Edge on a computer. Your answers stay on this page.');
    return;
  }
  if (live.pip) {
    live.pip.focus();
    return;
  }
  try {
    const pip = await window.documentPictureInPicture.requestWindow({ width: 440, height: 400 });
    document.querySelectorAll('link[rel="stylesheet"]').forEach((link) => {
      const copy = pip.document.createElement('link');
      copy.rel = 'stylesheet';
      copy.href = link.href;
      pip.document.head.append(copy);
    });
    pip.document.title = 'CallCue answers';
    pip.document.body.className = 'pip-body';
    pip.document.body.append($('cuePanel'));
    $('pipPlaceholder').hidden = false;
    $('popOutButton').textContent = 'Answers are popped out';
    pip.addEventListener('pagehide', () => {
      $('panelHome').append($('cuePanel'));
      $('pipPlaceholder').hidden = true;
      $('popOutButton').textContent = 'Pop out answers';
      if (live) live.pip = null;
    });
    live.pip = pip;
  } catch {
    toast('Could not open the pop-out window. Try the button again.');
  }
}

async function endSession(reason = 'user') {
  if (!live || live.ending) return;
  const session = live;
  session.ending = true;
  clearInterval(session.timer);
  session.listener.stop();
  session.abort?.abort();
  session.stream.getTracks().forEach((track) => track.stop());
  if (session.pip) session.pip.close();

  let refunded = false;
  try {
    const result = await getJson(`/api/sessions/${session.id}/end`, { method: 'POST' });
    refunded = result.refunded;
  } catch {
    refunded = false;
  }
  live = null;

  const messages = {
    user: 'Nice work. Good luck!',
    stopped: 'Sharing stopped, so the session ended.',
    expired: 'Time is up for this session.',
    ended: 'This session was ended, possibly from another device.',
    not_found: 'This session could not be found.',
    limit: 'This session reached its usage limit.'
  };
  let text = messages[reason] || messages.user;
  if (refunded) text += ' You got no answers, so this session went back to your account.';
  $('endedText').textContent = text;
  showView('ended');
  try {
    await loadProfile();
    renderHome();
  } catch {
    // The home view refreshes again when opened.
  }
}

/* ---------- Chrome extension ---------- */

// Remembers "?link=extension" or "?link=desktop&state=..." across the Google sign-in redirect.
function captureLinkRequest() {
  const params = new URLSearchParams(location.search);
  const target = params.get('link');
  if (target !== 'extension' && target !== 'desktop') return;
  const state = params.get('state') || '';
  // The desktop app sends a random state and only accepts the link back if it matches.
  const valid = target === 'extension' || STATE_PATTERN.test(state);
  if (valid) {
    try {
      sessionStorage.setItem(LINK_FLAG, JSON.stringify({ target, state: target === 'desktop' ? state : '' }));
    } catch {
      // Without storage the user can press Connect extension after signing in.
    }
  }
  params.delete('link');
  params.delete('state');
  const rest = params.toString();
  history.replaceState(null, '', `${location.pathname}${rest ? `?${rest}` : ''}`);
}

function takeLinkRequest() {
  try {
    const raw = sessionStorage.getItem(LINK_FLAG);
    sessionStorage.removeItem(LINK_FLAG);
    const request = raw ? JSON.parse(raw) : null;
    if (request?.target === 'extension') return { target: 'extension' };
    if (request?.target === 'desktop' && STATE_PATTERN.test(request.state)) return request;
  } catch {
    // Treated as no link request.
  }
  return null;
}

function runLinkRequest(request) {
  return request.target === 'desktop' ? linkDesktop(request.state) : linkExtension();
}

function sendToExtension(token) {
  return new Promise((resolve) => {
    const timer = setTimeout(() => {
      window.removeEventListener('message', onMessage);
      resolve(false);
    }, 3000);
    function onMessage(event) {
      if (event.source !== window || event.origin !== location.origin) return;
      if (event.data?.source !== 'callcue-extension' || event.data.type !== 'linked') return;
      clearTimeout(timer);
      window.removeEventListener('message', onMessage);
      resolve(Boolean(event.data.ok));
    }
    window.addEventListener('message', onMessage);
    window.postMessage({ source: 'callcue-site', type: 'link', token }, location.origin);
  });
}

async function linkExtension() {
  $('extTitle').textContent = 'Connecting the extension…';
  $('extText').textContent = '';
  showView('extension');
  try {
    const { token } = await getJson('/api/extension/link', { method: 'POST' });
    if (await sendToExtension(token)) {
      $('extTitle').textContent = 'Extension connected';
      $('extText').textContent = 'Open your Google Meet or Teams tab, click the CallCue icon in the Chrome toolbar and press Start.';
    } else {
      $('extTitle').textContent = 'Extension not found';
      $('extText').textContent = 'Install the CallCue extension in this Chrome, refresh this page and press Connect extension again.';
    }
  } catch (err) {
    $('extTitle').textContent = 'Could not connect the extension';
    $('extText').textContent = err.message;
  }
}

let desktopLink = '';

async function linkDesktop(state) {
  $('desktopTitle').textContent = 'Connecting the CallCue app…';
  $('desktopText').textContent = '';
  $('desktopOpen').hidden = true;
  showView('desktop');
  try {
    const { token } = await getJson('/api/extension/link', { method: 'POST' });
    desktopLink = `callcue://link?token=${encodeURIComponent(token)}&state=${encodeURIComponent(state)}`;
    $('desktopTitle').textContent = 'Return to the CallCue app';
    $('desktopText').textContent = 'You are signed in. If your browser asks, allow it to open CallCue. You can close this tab afterwards.';
    $('desktopOpen').hidden = false;
    location.assign(desktopLink);
  } catch (err) {
    $('desktopTitle').textContent = 'Could not connect the CallCue app';
    $('desktopText').textContent = err.message;
  }
}

/* ---------- Wiring ---------- */

function bind() {
  $('googleSignIn').addEventListener('click', async () => {
    busy($('googleSignIn'), true, 'Opening Google…');
    try {
      await signInWithGoogle();
    } catch {
      toast('Could not open Google sign-in. Refresh the page and try again.');
      busy($('googleSignIn'), false);
    }
  });

  $('signOut').addEventListener('click', async () => {
    if (live) await endSession('user');
    await signOut();
  });

  $('cvInput').addEventListener('input', () => updateCount($('cvInput'), $('cvCount')));
  $('jobInput').addEventListener('input', () => updateCount($('jobInput'), $('jobCount')));
  $('cvNext').addEventListener('click', () => {
    setSetupStep(2);
    $('jobInput').focus();
  });
  $('jobBack').addEventListener('click', () => setSetupStep(1));
  restoreMode();
  document.querySelectorAll('input[name="mode"]').forEach((input) => {
    input.addEventListener('change', () => {
      try {
        localStorage.setItem(MODE_KEY, selectedMode());
      } catch {
        // The choice just is not remembered.
      }
    });
  });
  $('jobSave').addEventListener('click', saveProfile);

  $('startButton').addEventListener('click', () => {
    $('connectError').hidden = true;
    if (!captureSupported()) {
      $('connectError').textContent = 'Live answers need Chrome or Edge on a computer.';
      $('connectError').hidden = false;
      $('connectButton').disabled = true;
    } else {
      $('connectButton').disabled = false;
    }
    showView('connect');
  });
  $('connectBack').addEventListener('click', () => showView('home'));
  $('connectButton').addEventListener('click', connectCall);

  $('buySingle').addEventListener('click', () => buy('single', $('buySingle')));
  $('buyPack').addEventListener('click', () => buy('pack3', $('buyPack')));
  $('editProfile').addEventListener('click', openSetup);
  $('connectExtension').addEventListener('click', linkExtension);
  $('extHome').addEventListener('click', () => {
    renderHome();
    showView('home');
  });
  $('desktopOpen').addEventListener('click', () => {
    if (desktopLink) location.assign(desktopLink);
  });
  $('desktopHome').addEventListener('click', () => {
    renderHome();
    showView('home');
  });
  $('deleteAccount').addEventListener('click', async () => {
    const sure = window.confirm('Delete your account, saved details and remaining sessions? This cannot be undone.');
    if (!sure) return;
    try {
      await apiFetch('/api/account', { method: 'DELETE' });
      profile = null;
      await signOut();
      showView('login');
      toast('Your account was deleted.');
    } catch (err) {
      toast(err.message);
    }
  });

  $('textSmaller').addEventListener('click', () => setCueSize(cueSize - 2));
  $('textLarger').addEventListener('click', () => setCueSize(cueSize + 2));
  $('popOutButton').addEventListener('click', popOut);
  $('endButton').addEventListener('click', () => endSession('user'));
  $('endedHome').addEventListener('click', () => {
    renderHome();
    showView('home');
  });

  window.addEventListener('pagehide', () => {
    if (live && !live.ending) sendOnExit(`/api/sessions/${live.id}/end`);
  });
}

async function onSignedInChange(signedIn) {
  if (!signedIn) {
    profile = null;
    showView('login');
    return;
  }
  try {
    await loadProfile();
    const request = takeLinkRequest();
    if (request) await runLinkRequest(request);
    else route();
  } catch (err) {
    toast(err.message);
    showView('login');
  }
}

async function start() {
  bind();
  captureLinkRequest();
  try {
    const signedIn = await initApi(onSignedInChange);
    if (!signedIn) {
      showView('login');
      return;
    }
    await loadProfile();
    const request = takeLinkRequest();
    if (request) {
      await runLinkRequest(request);
      return;
    }
    route();
    await waitForPayment();
  } catch (err) {
    showView('login');
    toast(err.message || 'Could not load CallCue. Refresh the page.');
  }
}

start();
