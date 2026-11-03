import test from 'node:test';
import assert from 'node:assert/strict';
import { Segmenter, encodeWav, SAMPLE_RATE } from '../src/segmenter.js';
import { AppCapture, listApps } from '../src/appaudio.js';
import { parseStart } from '../src/validate.js';

// 48 kHz stereo 16-bit PCM of a steady tone (amplitude 0..1) lasting `ms` milliseconds.
function pcm(amplitude, ms) {
  const frames = Math.round(48 * ms);
  const buffer = Buffer.alloc(frames * 4);
  for (let i = 0; i < frames; i += 1) {
    const value = Math.round(Math.sin(i / 5) * amplitude * 32767);
    buffer.writeInt16LE(value, i * 4);
    buffer.writeInt16LE(value, i * 4 + 2);
  }
  return buffer;
}

function makeSegmenter() {
  let time = 0;
  const segments = [];
  const speech = [];
  const segmenter = new Segmenter({
    now: () => time,
    onSegment: (segment) => segments.push(segment),
    onSpeech: () => speech.push(time)
  });
  return { segmenter, segments, speech, at: (ms) => { time = ms; } };
}

test('a WAV clip has a valid header and 16 kHz mono samples', () => {
  const wav = encodeWav(new Int16Array([1, -2, 3, -4]));
  assert.equal(wav.toString('ascii', 0, 4), 'RIFF');
  assert.equal(wav.toString('ascii', 8, 12), 'WAVE');
  assert.equal(wav.readUInt16LE(22), 1);
  assert.equal(wav.readUInt32LE(24), SAMPLE_RATE);
  assert.equal(wav.readUInt32LE(40), 8);
  assert.equal(wav.readInt16LE(44 + 2), -2);
  assert.equal(wav.length, 44 + 8);
});

test('speech followed by 1.5 seconds of quiet becomes one finished question', () => {
  const { segmenter, segments, speech, at } = makeSegmenter();
  at(0);
  segmenter.push(pcm(0.3, 500));
  assert.deepEqual(speech, [0]);
  at(600);
  segmenter.push(pcm(0.3, 500));
  at(1500);
  segmenter.tick();
  assert.equal(segments.length, 0);
  at(2200);
  segmenter.tick();
  assert.equal(segments.length, 1);
  assert.equal(segments[0].endOfTurn, true);
  assert.equal(segments[0].mimeType, 'audio/wav');
  // About one second of 16 kHz mono audio (two 500 ms pushes) plus the WAV header.
  assert.ok(segments[0].audio.length > 44 + 16000 * 2 * 0.9);
});

test('quiet sound never becomes a clip', () => {
  const { segmenter, segments, speech, at } = makeSegmenter();
  for (let ms = 0; ms < 5000; ms += 500) {
    at(ms);
    segmenter.push(pcm(0.002, 500));
    segmenter.tick();
  }
  assert.equal(segments.length, 0);
  assert.equal(speech.length, 0);
});

test('a very long monologue is cut after 25 seconds without ending the turn', () => {
  const { segmenter, segments, at } = makeSegmenter();
  for (let ms = 0; ms <= 26000; ms += 500) {
    at(ms);
    segmenter.push(pcm(0.3, 500));
    segmenter.tick();
  }
  assert.equal(segments.length, 1);
  assert.equal(segments[0].endOfTurn, false);
});

test('odd chunk sizes are carried over instead of dropped', () => {
  const { segmenter } = makeSegmenter();
  // 4 frames = 12 mono samples at 48 kHz would be 4 samples at 16 kHz; 5 frames leaves 2 over.
  const first = segmenter.toMono16k(pcm(0.3, 5 / 48));
  assert.equal(first.length, Math.floor(5 / 3));
  assert.equal(segmenter.carry.length, 5 % 3);
});

function fakeNative(windows = []) {
  const calls = { start: [], stop: 0 };
  const native = {
    getVisibleWindows: () => windows,
    startLoopbackCapture: (pid, onChunk, onFinish) => {
      calls.start.push({ pid, onChunk, onFinish });
    },
    stopLoopbackCapture: () => {
      calls.stop += 1;
    }
  };
  return { native, calls };
}

test('only meeting apps are offered, once each', () => {
  const { native } = fakeNative([
    { processName: 'explorer.exe', processId: 1 },
    { processName: 'Chrome.exe', processId: 2 },
    { processName: 'chrome.exe', processId: 2 },
    { processName: 'ms-teams.exe', processId: 3 },
    { processName: 'Spotify.exe', processId: 4 }
  ]);
  assert.deepEqual(listApps(native).map((item) => [item.pid, item.label]), [[2, 'Google Chrome'], [3, 'Microsoft Teams']]);
  assert.deepEqual(listApps(null), []);
});

test('an app capture finds Chrome again after it was closed', () => {
  const windows = [{ processName: 'chrome.exe', processId: 10 }];
  const { native, calls } = fakeNative(windows);
  const events = [];
  const capture = new AppCapture({
    native,
    processName: 'chrome.exe',
    onSegment: () => {},
    onSpeech: () => {},
    onLost: () => events.push('lost'),
    onRecovered: () => events.push('recovered')
  });
  capture.start(10);
  assert.equal(calls.start.length, 1);

  // Chrome closes: the capture reports it and waits.
  windows.length = 0;
  calls.start[0].onFinish();
  assert.deepEqual(events, ['lost']);
  capture.lookAgain();
  assert.deepEqual(events, ['lost']);

  // Chrome opens again with a new process.
  windows.push({ processName: 'chrome.exe', processId: 77 });
  capture.lookAgain();
  assert.deepEqual(events, ['lost', 'recovered']);
  assert.equal(calls.start.at(-1).pid, 77);

  // The finish call of the old capture is ignored.
  calls.start[0].onFinish();
  assert.deepEqual(events, ['lost', 'recovered']);
  capture.stop();
});

test('stopping an app capture ends it quietly', () => {
  const { native, calls } = fakeNative([{ processName: 'chrome.exe', processId: 10 }]);
  const events = [];
  const capture = new AppCapture({
    native,
    processName: 'chrome.exe',
    onSegment: () => {},
    onSpeech: () => {},
    onLost: () => events.push('lost'),
    onRecovered: () => events.push('recovered')
  });
  capture.start(10);
  capture.stop();
  calls.start[0].onFinish();
  assert.equal(calls.stop, 1);
  assert.deepEqual(events, []);
});

test('the start request names a mode and a sound source', () => {
  assert.deepEqual(parseStart({ mode: 'meeting', source: { kind: 'system' } }), { mode: 'meeting', source: { kind: 'system' } });
  assert.deepEqual(parseStart({ mode: 'interview', source: { kind: 'app', pid: 42 } }), { mode: 'interview', source: { kind: 'app', pid: 42 } });
  assert.equal(parseStart({ mode: 'coaching', source: { kind: 'system' } }), null);
  assert.equal(parseStart({ mode: 'meeting', source: { kind: 'app', pid: -1 } }), null);
  assert.equal(parseStart({ mode: 'meeting', source: { kind: 'app', pid: '42' } }), null);
  assert.equal(parseStart({ mode: 'meeting', source: { kind: 'file' } }), null);
  assert.equal(parseStart({ mode: 'meeting' }), null);
  assert.equal(parseStart('meeting'), null);
});
