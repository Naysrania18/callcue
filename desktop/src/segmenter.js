// Turns the raw sound of one app (48 kHz, 16-bit stereo PCM) into one small WAV clip per spoken utterance.
// Same rules as the Chrome extension (extension/offscreen.js): a pause of 1.5 s ends a question.

export const SAMPLE_RATE = 16000;
const SILENCE_MS = 1500;
const VOICE_RMS = 0.012;
const MAX_SEGMENT_MS = 25000;
const PREROLL_MS = 300;
const MIN_WAV_BYTES = 1500;
const DOWNSAMPLE = 3; // 48 kHz to 16 kHz

// 16-bit mono PCM wrapped in a WAV header, which the server and Whisper accept.
export function encodeWav(samples) {
  const data = Buffer.alloc(samples.length * 2);
  for (let i = 0; i < samples.length; i += 1) data.writeInt16LE(samples[i], i * 2);
  const header = Buffer.alloc(44);
  header.write('RIFF', 0);
  header.writeUInt32LE(36 + data.length, 4);
  header.write('WAVE', 8);
  header.write('fmt ', 12);
  header.writeUInt32LE(16, 16);
  header.writeUInt16LE(1, 20); // PCM
  header.writeUInt16LE(1, 22); // mono
  header.writeUInt32LE(SAMPLE_RATE, 24);
  header.writeUInt32LE(SAMPLE_RATE * 2, 28);
  header.writeUInt16LE(2, 32);
  header.writeUInt16LE(16, 34);
  header.write('data', 36);
  header.writeUInt32LE(data.length, 40);
  return Buffer.concat([header, data]);
}

export class Segmenter {
  // onSegment({ audio, mimeType, endOfTurn }) per clip; onSpeech() when someone starts talking.
  constructor({ onSegment, onSpeech, now = () => performance.now() }) {
    this.onSegment = onSegment;
    this.onSpeech = onSpeech;
    this.now = now;
    this.carry = [];
    this.preroll = [];
    this.reset();
  }

  reset() {
    this.heard = false;
    this.parts = [];
    this.segmentStart = 0;
  }

  // Mono 16 kHz samples from stereo 48 kHz PCM. Left-over samples wait for the next chunk.
  toMono16k(buffer) {
    const bytes = Buffer.from(buffer);
    const frames = Math.floor(bytes.length / 4);
    const mono = this.carry;
    for (let i = 0; i < frames; i += 1) {
      mono.push((bytes.readInt16LE(i * 4) + bytes.readInt16LE(i * 4 + 2)) / 2);
    }
    const groups = Math.floor(mono.length / DOWNSAMPLE);
    const out = new Int16Array(groups);
    for (let g = 0; g < groups; g += 1) {
      let sum = 0;
      for (let k = 0; k < DOWNSAMPLE; k += 1) sum += mono[g * DOWNSAMPLE + k];
      out[g] = Math.round(sum / DOWNSAMPLE);
    }
    this.carry = mono.slice(groups * DOWNSAMPLE);
    return out;
  }

  push(buffer) {
    const samples = this.toMono16k(buffer);
    if (!samples.length) return;
    let sum = 0;
    for (let i = 0; i < samples.length; i += 1) sum += (samples[i] / 32768) ** 2;
    const rms = Math.sqrt(sum / samples.length);
    const now = this.now();

    if (rms > VOICE_RMS) {
      this.lastVoice = now;
      if (!this.heard) {
        this.heard = true;
        this.segmentStart = now;
        this.parts = this.preroll;
        this.preroll = [];
        this.onSpeech();
      }
    }
    if (this.heard) {
      this.parts.push(samples);
    } else {
      // Keep a little sound from before the first word so the clip does not start mid-syllable.
      this.preroll.push(samples);
      let total = this.preroll.reduce((sumLength, part) => sumLength + part.length, 0);
      while (total > (SAMPLE_RATE * PREROLL_MS) / 1000 && this.preroll.length > 1) total -= this.preroll.shift().length;
    }
  }

  // Call about every 50 ms. The app may send nothing at all while it is silent, so time is checked here.
  tick() {
    if (!this.heard) return;
    const now = this.now();
    if (now - this.lastVoice >= SILENCE_MS) this.finish(true);
    else if (now - this.segmentStart >= MAX_SEGMENT_MS) this.finish(false);
  }

  finish(endOfTurn) {
    const parts = this.parts;
    this.reset();
    const length = parts.reduce((sum, part) => sum + part.length, 0);
    const samples = new Int16Array(length);
    let offset = 0;
    parts.forEach((part) => {
      samples.set(part, offset);
      offset += part.length;
    });
    const audio = encodeWav(samples);
    if (audio.length >= MIN_WAV_BYTES) this.onSegment({ audio, mimeType: 'audio/wav', endOfTurn });
  }
}
