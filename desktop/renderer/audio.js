// Listens to the shared computer sound, detects when someone finishes speaking and records one clip per utterance.
// Same timings as the Chrome extension (extension/offscreen.js).

const SILENCE_MS = 1500;
const VOICE_RMS = 0.012;
const MAX_SEGMENT_MS = 25000;
const IDLE_SEGMENT_MS = 8000;
const TICK_MS = 50;
const MIN_BLOB_BYTES = 1500;

export class SpeechListener {
  // onSegment(blob, endOfTurn) is called for each recorded clip; onSpeech() when voice starts.
  constructor({ onSegment, onSpeech }) {
    this.onSegment = onSegment;
    this.onSpeech = onSpeech;
    this.running = false;
  }

  async start(stream) {
    this.stream = stream;
    this.context = new AudioContext();
    await this.context.resume();
    // Not connected to the speakers: the sound already plays on its own.
    const source = this.context.createMediaStreamSource(stream);
    this.analyser = this.context.createAnalyser();
    this.analyser.fftSize = 2048;
    source.connect(this.analyser);
    this.buffer = new Float32Array(this.analyser.fftSize);
    this.mimeType = ['audio/webm;codecs=opus', 'audio/webm'].find((type) => MediaRecorder.isTypeSupported(type)) || '';
    this.lastVoice = 0;
    this.running = true;
    this.startSegment();
    this.timer = setInterval(() => this.tick(), TICK_MS);
  }

  stop() {
    if (!this.running) return;
    this.running = false;
    clearInterval(this.timer);
    try {
      if (this.recorder && this.recorder.state !== 'inactive') {
        this.recorder.onstop = null;
        this.recorder.stop();
      }
    } catch {
      // Already stopped.
    }
    this.stream.getTracks().forEach((track) => track.stop());
    this.context.close().catch(() => {});
  }

  startSegment() {
    const recorder = new MediaRecorder(this.stream, this.mimeType ? { mimeType: this.mimeType } : undefined);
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
    this.startSegment();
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
