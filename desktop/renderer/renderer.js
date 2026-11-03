import { SpeechListener } from './audio.js';
import { buildAnswer } from './answer.js';

const MAX_HISTORY = 4;
const STATUS_TEXT = {
  listening: 'Listening',
  hearing: 'Hearing speech',
  thinking: 'Thinking',
  answering: 'Answering',
  error: 'Connection problem'
};
const END_MESSAGES = {
  user: 'Session ended.',
  stopped: 'Sharing stopped, so the session ended.',
  expired: 'Time is up for this session.',
  ended: 'This session was ended, possibly from another device.',
  not_found: 'This session could not be found.',
  limit: 'This session reached its usage limit.'
};

const $ = (id) => document.getElementById(id);
const api = window.callcue;

let state = null;
let fontSize = 19;
let live = null;
let starting = false;
let profilePrompted = false;

/* ---------- Screens ---------- */

function showScreen(name) {
  document.querySelectorAll('[data-screen]').forEach((section) => {
    section.hidden = section.dataset.screen !== name;
  });
}

function showNotice(element, message) {
  element.textContent = message || '';
  element.hidden = !message;
}

function balanceText() {
  if (state.freeAvailable) return '1 free session';
  if (state.credits > 0) return state.credits === 1 ? '1 session left' : `${state.credits} sessions left`;
  return 'No sessions left';
}

function renderState() {
  if (!state?.signedIn) {
    showScreen('signedout');
    return;
  }
  $('email').textContent = state.email;
  $('balance').textContent = balanceText();
  $('start').disabled = starting || (!state.freeAvailable && state.credits <= 0 && !state.offline);
  // First time after signing in with nothing saved yet: offer to paste the CV and meeting context.
  if (!state.hasProfile && !state.offline && !profilePrompted) {
    profilePrompted = true;
    openProfile();
    return;
  }
  showScreen('ready');
  loadSources();
}

async function openProfile() {
  showNotice($('profileNotice'), '');
  showScreen('profile');
  const result = await api.getProfile();
  if (!result.ok) {
    showNotice($('profileNotice'), result.message || 'Could not load your details.');
    return;
  }
  $('aboutInput').value = result.about;
  $('contextInput').value = result.context;
  $('aboutInput').focus();
}

async function saveProfile() {
  $('saveProfile').disabled = true;
  const result = await api.saveProfile($('aboutInput').value, $('contextInput').value);
  $('saveProfile').disabled = false;
  if (!result.ok) {
    showNotice($('profileNotice'), result.message || 'Could not save. Try again.');
    return;
  }
  await refresh();
}

async function refresh() {
  state = await api.getState();
  setFontSize(state?.fontSize || fontSize, false);
  renderState();
}

// "Listen to": one open meeting app (Chrome by default) or the whole computer's sound.
async function loadSources() {
  const select = $('source');
  const previous = select.value;
  const apps = await api.listSources();
  const options = apps.map((item) => {
    const option = document.createElement('option');
    option.value = `app:${item.pid}`;
    option.textContent = `${item.label} only`;
    return option;
  });
  const whole = document.createElement('option');
  whole.value = 'system';
  whole.textContent = 'Whole computer sound';
  select.replaceChildren(...options, whole);
  if ([...select.options].some((option) => option.value === previous)) select.value = previous;
  $('sourceHint').hidden = apps.length > 0;
}

function selectedSource() {
  const value = $('source').value;
  const pid = Number(value.startsWith('app:') ? value.slice(4) : NaN);
  return Number.isInteger(pid) && pid > 0 ? { kind: 'app', pid } : { kind: 'system' };
}

function selectedMode() {
  return document.querySelector('input[name="mode"]:checked')?.value === 'interview' ? 'interview' : 'meeting';
}

function setFontSize(size, save = true) {
  fontSize = Math.min(34, Math.max(14, size));
  $('panel').style.setProperty('--fs', `${fontSize}px`);
  if (save) api.setFontSize(fontSize);
}

/* ---------- Live session ---------- */

function setStatus(name) {
  $('dot').className = `dot ${name}`;
  $('status').textContent = STATUS_TEXT[name] || name;
}

function renderCue() {
  const hasAnswer = Boolean(live.currentText.trim());
  $('empty').hidden = hasAnswer || live.history.length > 0;
  $('current').replaceChildren(hasAnswer ? buildAnswer(live.currentText) : '');
  $('history').replaceChildren(...live.history.map(buildAnswer));
  $('history').hidden = live.history.length === 0;
}

function resetCue() {
  $('empty').hidden = false;
  $('current').replaceChildren();
  $('history').replaceChildren();
  $('history').hidden = true;
  $('liveError').hidden = true;
  $('heard').textContent = 'Heard: nothing yet';
  $('heard').title = '';
  setStatus('listening');
}

function tickTimer() {
  if (!live) return;
  const remaining = Math.max(0, live.expiresAt - Date.now());
  const minutes = Math.floor(remaining / 60000);
  const seconds = Math.floor((remaining % 60000) / 1000);
  $('timer').textContent = `${String(minutes).padStart(2, '0')}:${String(seconds).padStart(2, '0')}`;
}

// Captures the computer's sound (Windows loopback). The video part is thrown away straight away.
async function captureSound() {
  const shared = await navigator.mediaDevices.getDisplayMedia({ video: true, audio: true });
  shared.getVideoTracks().forEach((track) => {
    track.stop();
    shared.removeTrack(track);
  });
  if (!shared.getAudioTracks().length) {
    shared.getTracks().forEach((track) => track.stop());
    throw new Error('no-audio');
  }
  return shared;
}

function makeListener() {
  return new SpeechListener({
    onSegment: async (blob, endOfTurn) => api.sendSegment(await blob.arrayBuffer(), blob.type || 'audio/webm', endOfTurn),
    onSpeech: () => api.sendSpeech()
  });
}

// Windows loopback follows the speaker or earphones that were the default when it started.
// If that device goes away, listen again on the new one instead of ending the session.
function watchSound(stream) {
  stream.getAudioTracks()[0].addEventListener('ended', () => {
    if (live && live.stream === stream) reconnectSound(true);
  });
}

async function reconnectSound(automatic = false) {
  if (!live || live.reconnecting) return;
  if (live.source.kind === 'app') {
    // The main process looks for the app again and keeps listening.
    $('liveError').hidden = true;
    api.reconnectSource();
    return;
  }
  live.reconnecting = true;
  $('reconnect').disabled = true;
  try {
    const stream = await captureSound();
    live.listener.stop();
    const listener = makeListener();
    await listener.start(stream);
    live.listener = listener;
    live.stream = stream;
    watchSound(stream);
    $('liveError').hidden = true;
    setStatus('listening');
  } catch {
    $('liveError').textContent = automatic
      ? 'Your sound device changed. If answers stop, press Reconnect sound.'
      : 'Could not reconnect to your sound. Check your speakers or earphones and try again.';
    $('liveError').hidden = false;
  } finally {
    if (live) live.reconnecting = false;
    $('reconnect').disabled = false;
  }
}

async function startSession() {
  if (starting || live) return;
  starting = true;
  showNotice($('readyNotice'), '');
  $('start').disabled = true;
  const source = selectedSource();
  let stream = null;
  // One app's sound is captured by the main process. "Whole computer sound" is captured here in the window.
  if (source.kind === 'system') {
    try {
      stream = await captureSound();
    } catch (err) {
      showNotice($('readyNotice'), err.message === 'no-audio'
        ? 'No computer sound was available. Check that your sound output is on and try again.'
        : 'Could not listen to your computer\'s sound. Try again.');
      starting = false;
      renderState();
      return;
    }
  }

  const result = await api.startSession(selectedMode(), source);
  if (!result.ok) {
    stream?.getTracks().forEach((track) => track.stop());
    showNotice($('readyNotice'), result.message || 'Could not start the session.');
    starting = false;
    await refresh();
    return;
  }

  live = { source, listener: null, stream, expiresAt: result.expiresAt, currentText: '', currentId: null, history: [], timer: null, reconnecting: false };
  if (stream) {
    try {
      live.listener = makeListener();
      watchSound(stream);
      await live.listener.start(stream);
    } catch {
      // The session ends right away, which also gives the unused session back.
      await api.endSession();
      starting = false;
      return;
    }
  }
  starting = false;
  resetCue();
  showScreen('live');
  live.timer = setInterval(tickTimer, 1000);
  tickTimer();
}

function stopLive() {
  if (!live) return;
  clearInterval(live.timer);
  live.listener?.stop();
  live = null;
}

async function onEnded(event) {
  stopLive();
  starting = false;
  await refresh();
  let message = END_MESSAGES[event.reason] || END_MESSAGES.user;
  if (event.refunded) message += ' You got no answers, so this session went back to your account.';
  showNotice($('readyNotice'), message);
}

function onEvent(event) {
  if (!event || typeof event !== 'object') return;
  switch (event.type) {
    case 'auth-changed':
      showNotice($('signedOutNotice'), '');
      refresh();
      break;
    case 'auth-error':
      showNotice($('signedOutNotice'), event.message);
      break;
    case 'ended':
      onEnded(event);
      break;
    default:
      break;
  }
  if (!live) return;
  switch (event.type) {
    case 'status':
      setStatus(event.state);
      break;
    case 'transcript':
      $('heard').textContent = `Heard: ${event.text}`;
      $('heard').title = event.text;
      break;
    case 'answer-start':
      if (live.currentText.trim()) {
        live.history.unshift(live.currentText);
        live.history.length = Math.min(live.history.length, MAX_HISTORY);
      }
      live.currentId = event.id;
      live.currentText = '';
      $('liveError').hidden = true;
      setStatus('answering');
      renderCue();
      break;
    case 'answer-delta':
      if (event.id !== live.currentId) break;
      live.currentText += event.text;
      renderCue();
      break;
    case 'recovered':
      $('liveError').hidden = true;
      setStatus('listening');
      break;
    case 'error':
      $('liveError').textContent = event.message;
      $('liveError').hidden = false;
      setStatus('error');
      break;
    default:
      break;
  }
}

/* ---------- Window controls ---------- */

function bindResizeGrip() {
  const grip = $('grip');
  let drag = null;
  let frame = 0;
  grip.addEventListener('pointerdown', (event) => {
    if (event.button !== 0) return;
    drag = { x: event.screenX, y: event.screenY, width: window.innerWidth, height: window.innerHeight };
    grip.setPointerCapture(event.pointerId);
  });
  grip.addEventListener('pointermove', (event) => {
    if (!drag || frame) return;
    const width = drag.width + event.screenX - drag.x;
    const height = drag.height + event.screenY - drag.y;
    frame = requestAnimationFrame(() => {
      frame = 0;
      api.resizeTo(width, height);
    });
  });
  const stop = () => {
    drag = null;
  };
  grip.addEventListener('pointerup', stop);
  grip.addEventListener('pointercancel', stop);
}

function bind() {
  $('signIn').addEventListener('click', async () => {
    showNotice($('signedOutNotice'), 'Finish signing in in your browser, then come back here.');
    await api.signIn();
  });
  $('start').addEventListener('click', startSession);
  $('editProfile').addEventListener('click', openProfile);
  $('saveProfile').addEventListener('click', saveProfile);
  $('skipProfile').addEventListener('click', () => showScreen('ready'));
  $('buy').addEventListener('click', () => api.openBuy());
  $('signOut').addEventListener('click', async () => {
    state = await api.signOut();
    profilePrompted = false;
    showNotice($('readyNotice'), '');
    renderState();
  });
  $('end').addEventListener('click', () => api.endSession());
  $('reconnect').addEventListener('click', () => reconnectSound(false));
  let deviceTimer = null;
  navigator.mediaDevices.addEventListener('devicechange', () => {
    clearTimeout(deviceTimer);
    deviceTimer = setTimeout(() => {
      // Only the whole-computer capture follows the default speaker; one app's sound does not.
      if (live?.source.kind === 'system') reconnectSound(true);
    }, 1200);
  });
  $('smaller').addEventListener('click', () => setFontSize(fontSize - 2));
  $('larger').addEventListener('click', () => setFontSize(fontSize + 2));
  $('minimize').addEventListener('click', () => api.minimize());
  $('close').addEventListener('click', () => api.close());
  bindResizeGrip();
  api.onEvent(onEvent);
}

bind();
refresh();
