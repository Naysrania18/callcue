// Captures the call tab's audio, detects when someone finishes speaking, and asks the
// CallCue server for a transcript and a streamed answer. All AI keys stay on the server.

const SILENCE_MS = 1500;
const VOICE_RMS = 0.012;
const MAX_SEGMENT_MS = 25000;
const IDLE_SEGMENT_MS = 8000;
const TICK_MS = 50;
const MIN_BLOB_BYTES = 1500;
const CONTEXT_LINES = 12;
const SESSION_END_CODES = new Set(['ended', 'expired', 'not_found', 'limit']);

let session = null;

function emit(event, data = {}) {
  chrome.runtime.sendMessage({ target: 'background', type: 'to-tab', payload: { event, ...data } }).catch(() => {});
}

function endSession(reason) {
  chrome.runtime.sendMessage({ target: 'background', type: 'session-ended', reason }).catch(() => {});
}

class ServerError extends Error {
  constructor(status, code, message) {
    super(message);
    this.status = status;
    this.code = code;
  }
}

chrome.runtime.onMessage.addListener((message, _sender, sendResponse) => {
  if (message?.target !== 'offscreen') return false;
  if (message.type === 'start') {
    start(message)
      .then(() => sendResponse({ ok: true }))
      .catch((err) => {
        stop();
        sendResponse({ ok: false, error: `Could not hear the call tab: ${err.message}` });
      });
    return true;
  }
  if (message.type === 'stop') {
    stop();
    sendResponse({ ok: true });
  }
  return false;
});

async function server(path, { json, body, headers = {}, signal } = {}) {
  const finalHeaders = { authorization: `Bearer ${session.token}`, ...headers };
  if (json !== undefined) finalHeaders['content-type'] = 'application/json';
  let response;
  try {
    response = await fetch(`${session.siteUrl}${path}`, {
      method: 'POST',
      headers: finalHeaders,
      body: json !== undefined ? JSON.stringify(json) : body,
      signal
    });
  } catch (err) {
    if (err.name === 'AbortError') throw err;
    throw new ServerError(0, 'offline', 'Connection problem. The next question will try again.');
  }
  if (!response.ok) {
    let detail = null;
    try {
      detail = (await response.json()).error;
    } catch {
      detail = null;
    }
    throw new ServerError(response.status, detail?.code || 'error', detail?.message || 'Something went wrong.');
  }
  return response;
}

function handleError(err) {
  if (!session || err.name === 'AbortError') return;
  if (SESSION_END_CODES.has(err.code)) {
    endSession(err.code);
    return;
  }
  emit('error', { message: err.message });
  emit('status', { state: 'listening' });
}

async function start({ streamId, sessionId, siteUrl, token }) {
  stop();
  const stream = await navigator.mediaDevices.getUserMedia({
    audio: { mandatory: { chromeMediaSource: 'tab', chromeMediaSourceId: streamId } },
    video: false
  });

  const context = new AudioContext();
  await context.resume();
  const source = context.createMediaStreamSource(stream);
  // Capturing a tab mutes it for you; send the sound back out so you still hear the call.
  source.connect(context.destination);
  const analyser = context.createAnalyser();
  analyser.fftSize = 2048;
  source.connect(analyser);

  const mimeType = ['audio/webm;codecs=opus', 'audio/webm'].find((type) => MediaRecorder.isTypeSupported(type)) || '';

  session = {
    stream,
    context,
    analyser,
    mimeType,
    sessionId,
    siteUrl,
    token,
    buffer: new Float32Array(analyser.fftSize),
    transcript: [],
    answeredCount: 0,
    queue: Promise.resolve(),
    recorder: null,
    chunks: [],
    segmentStart: 0,
    heardSpeech: false,
    lastVoice: 0,
    timer: null,
    abort: null,
    answerId: 0
  };

  stream.getAudioTracks()[0].addEventListener('ended', () => {
    chrome.runtime.sendMessage({ target: 'background', type: 'capture-ended' }).catch(() => {});
  });

  startSegment();
  session.timer = setInterval(tick, TICK_MS);
}

function stop() {
  const s = session;
  if (!s) return;
  session = null;
  clearInterval(s.timer);
  s.abort?.abort();
  try {
    if (s.recorder && s.recorder.state !== 'inactive') {
      s.recorder.onstop = null;
      s.recorder.stop();
    }
  } catch {
    // Already stopped.
  }
  s.stream.getTracks().forEach((track) => track.stop());
  s.context.close().catch(() => {});
}

function startSegment() {
  const s = session;
  const recorder = new MediaRecorder(s.stream, s.mimeType ? { mimeType: s.mimeType } : undefined);
  const chunks = [];
  recorder.ondataavailable = (event) => {
    if (event.data.size) chunks.push(event.data);
  };
  recorder.start();
  s.recorder = recorder;
  s.chunks = chunks;
  s.segmentStart = performance.now();
  s.heardSpeech = false;
}

function endSegment(endOfTurn) {
  const s = session;
  const { recorder, chunks, heardSpeech } = s;
  recorder.onstop = () => {
    if (!heardSpeech) return;
    const blob = new Blob(chunks, { type: recorder.mimeType || 'audio/webm' });
    if (blob.size >= MIN_BLOB_BYTES) enqueue(s, blob, endOfTurn);
  };
  recorder.stop();
  startSegment();
}

function tick() {
  const s = session;
  if (!s) return;
  s.analyser.getFloatTimeDomainData(s.buffer);
  let sum = 0;
  for (let i = 0; i < s.buffer.length; i += 1) sum += s.buffer[i] * s.buffer[i];
  const rms = Math.sqrt(sum / s.buffer.length);
  const now = performance.now();

  if (rms > VOICE_RMS) {
    s.lastVoice = now;
    if (!s.heardSpeech) {
      s.heardSpeech = true;
      emit('status', { state: 'hearing' });
    }
  }

  const age = now - s.segmentStart;
  if (s.heardSpeech && now - s.lastVoice >= SILENCE_MS) endSegment(true);
  else if (s.heardSpeech && age >= MAX_SEGMENT_MS) endSegment(false);
  else if (!s.heardSpeech && age >= IDLE_SEGMENT_MS) endSegment(false);
}

function enqueue(s, blob, endOfTurn) {
  // One transcription at a time keeps the transcript in spoken order.
  s.queue = s.queue.then(async () => {
    if (session !== s) return;
    try {
      if (endOfTurn) emit('status', { state: 'thinking' });
      const response = await server(`/api/sessions/${s.sessionId}/transcribe`, {
        body: blob,
        headers: { 'content-type': blob.type || 'audio/webm' }
      });
      const { text } = await response.json();
      if (session !== s) return;
      if (text) {
        s.transcript.push(text);
        emit('transcript', { text });
      }
      if (endOfTurn && s.transcript.length > s.answeredCount) answer(s);
      else if (endOfTurn) emit('status', { state: 'listening' });
    } catch (err) {
      handleError(err);
    }
  });
}

async function answer(s) {
  const latest = s.transcript.slice(s.answeredCount).join(' ');
  const earlier = s.transcript.slice(Math.max(0, s.answeredCount - CONTEXT_LINES), s.answeredCount).join('\n');
  s.answeredCount = s.transcript.length;

  s.abort?.abort();
  const controller = new AbortController();
  s.abort = controller;
  const id = ++s.answerId;

  try {
    const response = await server(`/api/sessions/${s.sessionId}/answer`, {
      json: { latest, earlier },
      signal: controller.signal
    });
    const reader = response.body.getReader();
    const decoder = new TextDecoder();
    let started = false;
    while (true) {
      const { value, done } = await reader.read();
      if (done) break;
      const text = decoder.decode(value, { stream: true });
      if (!text) continue;
      if (!started) {
        started = true;
        emit('answer-start', { id });
      }
      emit('answer-delta', { id, text });
    }
    if (started) emit('answer-done', { id });
  } catch (err) {
    handleError(err);
  } finally {
    if (s.abort === controller) {
      s.abort = null;
      if (session === s) emit('status', { state: 'listening' });
    }
  }
}
