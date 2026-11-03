// Listens to the sound of one app (for example Chrome) through Windows' per-app audio capture.
// This works with any speakers or earphones and ignores every other app's sound.
import { createRequire } from 'node:module';
import { Segmenter } from './segmenter.js';

const TICK_MS = 50;
const RETRY_MS = 3000;

// Apps that can carry a meeting. The label is what the person sees.
const KNOWN_APPS = new Map([
  ['chrome.exe', 'Google Chrome'],
  ['msedge.exe', 'Microsoft Edge'],
  ['firefox.exe', 'Firefox'],
  ['brave.exe', 'Brave'],
  ['opera.exe', 'Opera'],
  ['ms-teams.exe', 'Microsoft Teams'],
  ['teams.exe', 'Microsoft Teams'],
  ['zoom.exe', 'Zoom'],
  ['slack.exe', 'Slack'],
  ['discord.exe', 'Discord']
]);

export function loadNative() {
  try {
    return createRequire(import.meta.url)('@kokapuk/application-loopback');
  } catch {
    return null;
  }
}

// [{ pid, processName, label }] for the meeting apps that have a window open right now.
export function listApps(native) {
  if (!native) return [];
  const found = new Map();
  native.getVisibleWindows().forEach((window) => {
    const processName = String(window.processName || '').toLowerCase();
    if (KNOWN_APPS.has(processName) && !found.has(processName)) {
      found.set(processName, { pid: window.processId, processName, label: KNOWN_APPS.get(processName) });
    }
  });
  return [...found.values()];
}

export class AppCapture {
  // onSegment / onSpeech as in Segmenter. onLost() when the app's sound stops (for example Chrome was closed),
  // onRecovered() when it is found again. The capture keeps looking for the app until stop().
  constructor({ native, processName, onSegment, onSpeech, onLost, onRecovered, now }) {
    this.native = native;
    this.processName = processName;
    this.onLost = onLost;
    this.onRecovered = onRecovered;
    this.segmenter = new Segmenter({ onSegment, onSpeech, now });
    this.stopped = true;
    this.lost = false;
    this.reattaching = false;
    this.generation = 0;
    this.ticker = null;
    this.retry = null;
  }

  start(pid) {
    this.stopped = false;
    this.ticker = setInterval(() => this.segmenter.tick(), TICK_MS);
    this.attach(pid);
  }

  // Each capture gets a number, so the "finished" call of an old capture is ignored.
  attach(pid) {
    const generation = ++this.generation;
    this.native.startLoopbackCapture(pid, (chunk) => this.segmenter.push(chunk), () => this.handleFinish(generation));
  }

  handleFinish(generation) {
    if (this.stopped || generation !== this.generation) return;
    if (this.reattaching) {
      this.reattaching = false;
      this.lost = true;
      this.lookAgain();
      if (this.lost) this.startRetry();
      return;
    }
    if (this.lost) return;
    this.lost = true;
    this.onLost();
    this.startRetry();
  }

  startRetry() {
    if (!this.retry) this.retry = setInterval(() => this.lookAgain(), RETRY_MS);
  }

  lookAgain() {
    const app = listApps(this.native).find((item) => item.processName === this.processName);
    if (!app) return;
    try {
      this.attach(app.pid);
    } catch {
      return;
    }
    clearInterval(this.retry);
    this.retry = null;
    if (this.lost) {
      this.lost = false;
      this.onRecovered();
    }
  }

  // For the "Reconnect sound" button: listen again, in case the app restarted with a new process.
  reconnect() {
    if (this.stopped) return;
    if (this.lost) {
      this.lookAgain();
      return;
    }
    this.reattaching = true;
    this.native.stopLoopbackCapture();
  }

  stop() {
    this.stopped = true;
    clearInterval(this.ticker);
    clearInterval(this.retry);
    this.ticker = null;
    this.retry = null;
    try {
      this.native.stopLoopbackCapture();
    } catch {
      // Nothing was running.
    }
  }
}
