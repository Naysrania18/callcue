const SILENCE_MS = 1500;       // pause that ends a question
const VOICE_RMS = 0.012;       // loudness that counts as speech
const MAX_SEGMENT_MS = 25000;  // long speech is sent in pieces
const IDLE_SEGMENT_MS = 8000;  // silent recordings are thrown away
const TICK_MS = 50;
const MIN_BLOB_BYTES = 1500;

export function captureSupported() {
  return Boolean(navigator.mediaDevices?.getDisplayMedia) && typeof MediaRecorder !== 'undefined';
}

export class NoAudioError extends Error {}

// Asks the person to pick their call tab. Must be called straight from a click.
export async function captureCallTab() {
  const stream = await navigator.mediaDevices.getDisplayMedia({
    video: { displaySurface: 'browser' },
    audio: {
      suppressLocalAudioPlayback: false,
      echoCancellation: false,
      noiseSuppression: false,
      autoGainControl: false
    },
    preferCurrentTab: false,
    selfBrowserSurface: 'exclude',
    surfaceSwitching: 'exclude',
    systemAudio: 'include',
    monitorTypeSurfaces: 'exclude'
  });
  if (!stream.getAudioTracks().length) {
    stream.getTracks().forEach((track) => track.stop());
    throw new NoAudioError('No audio was shared.');
  }
  return stream;
}

function pickMimeType() {
  const options = ['audio/webm;codecs=opus', 'audio/webm', 'audio/ogg;codecs=opus', 'audio/mp4'];
  return options.find((type) => MediaRecorder.isTypeSupported(type)) || '';
}

export class CallListener {
  constructor({ onSegment, onSpeech }) {
    this.onSegment = onSegment;
    this.onSpeech = onSpeech;
    this.running = false;
  }

  async start(stream) {
    this.audioStream = new MediaStream(stream.getAudioTracks());
    this.mimeType = pickMimeType();
    this.context = new AudioContext();
    await this.context.resume();
    const source = this.context.createMediaStreamSource(this.audioStream);
    this.analyser = this.context.createAnalyser();
    this.analyser.fftSize = 2048;
    source.connect(this.analyser);
    this.buffer = new Float32Array(this.analyser.fftSize);
    this.running = true;
    this.startSegment();
    this.timer = setInterval(() => this.tick(), TICK_MS);
  }

  stop() {
    if (!this.running) return;
    this.running = false;
    clearInterval(this.timer);
    if (this.recorder && this.recorder.state !== 'inactive') {
      this.recorder.onstop = null;
      this.recorder.stop();
    }
    this.context?.close().catch(() => {});
  }

  startSegment() {
    const recorder = new MediaRecorder(this.audioStream, this.mimeType ? { mimeType: this.mimeType } : undefined);
    const chunks = [];
    recorder.ondataavailable = (event) => {
      if (event.data.size) chunks.push(event.data);
    };
    recorder.start();
    this.recorder = recorder;
    this.chunks = chunks;
    this.segmentStart = performance.now();
    this.heardSpeech = false;
  }

  endSegment(endOfTurn) {
    const { recorder, chunks, heardSpeech } = this;
    recorder.onstop = () => {
      if (!heardSpeech) return;
      const blob = new Blob(chunks, { type: recorder.mimeType || 'audio/webm' });
      if (blob.size >= MIN_BLOB_BYTES) this.onSegment(blob, endOfTurn);
    };
    recorder.stop();
    if (this.running) this.startSegment();
  }

  tick() {
    if (!this.running) return;
    this.analyser.getFloatTimeDomainData(this.buffer);
    let sum = 0;
    for (let i = 0; i < this.buffer.length; i += 1) sum += this.buffer[i] * this.buffer[i];
    const rms = Math.sqrt(sum / this.buffer.length);
    const now = performance.now();

    if (rms > VOICE_RMS) {
      this.lastVoice = now;
      if (!this.heardSpeech) {
        this.heardSpeech = true;
        this.onSpeech();
      }
    }

    const age = now - this.segmentStart;
    if (this.heardSpeech && now - this.lastVoice >= SILENCE_MS) this.endSegment(true);
    else if (this.heardSpeech && age >= MAX_SEGMENT_MS) this.endSegment(false);
    else if (!this.heardSpeech && age >= IDLE_SEGMENT_MS) this.endSegment(false);
  }
}
