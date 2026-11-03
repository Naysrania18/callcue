// Every message from the window is checked here before main acts on it.

export const MAX_AUDIO_BYTES = 3 * 1024 * 1024;
export const MIN_SIZE = { width: 340, height: 220 };
export const MAX_SIZE = { width: 1400, height: 1200 };
export const FONT_RANGE = { min: 14, max: 34 };
const AUDIO_TYPES = new Set(['audio/webm', 'audio/ogg', 'audio/mp4']);

export function isMode(value) {
  return value === 'meeting' || value === 'interview';
}

// { mode, source } from the window. source is { kind: 'system' } or { kind: 'app', pid }. Returns null if invalid.
export function parseStart(payload) {
  if (!payload || typeof payload !== 'object' || !isMode(payload.mode)) return null;
  const source = payload.source;
  if (!source || typeof source !== 'object') return null;
  if (source.kind === 'system') return { mode: payload.mode, source: { kind: 'system' } };
  if (source.kind === 'app' && Number.isInteger(source.pid) && source.pid > 0) {
    return { mode: payload.mode, source: { kind: 'app', pid: source.pid } };
  }
  return null;
}

export function audioBaseType(mimeType) {
  if (typeof mimeType !== 'string' || mimeType.length > 100) return null;
  const base = mimeType.split(';')[0].trim().toLowerCase();
  return AUDIO_TYPES.has(base) ? base : null;
}

// Returns { audio: Buffer, mimeType, endOfTurn } or null when the message is not acceptable.
export function parseSegment(payload) {
  if (!payload || typeof payload !== 'object') return null;
  const { data, mimeType, endOfTurn } = payload;
  const isBuffer = data instanceof ArrayBuffer || ArrayBuffer.isView(data);
  if (!isBuffer || typeof endOfTurn !== 'boolean') return null;
  if (!audioBaseType(mimeType)) return null;
  const audio = data instanceof ArrayBuffer ? Buffer.from(data) : Buffer.from(data.buffer, data.byteOffset, data.byteLength);
  if (audio.length === 0 || audio.length > MAX_AUDIO_BYTES) return null;
  return { audio, mimeType, endOfTurn };
}

export function parseSize(payload) {
  if (!payload || typeof payload !== 'object') return null;
  const { width, height } = payload;
  if (!Number.isFinite(width) || !Number.isFinite(height)) return null;
  return {
    width: Math.round(Math.min(MAX_SIZE.width, Math.max(MIN_SIZE.width, width))),
    height: Math.round(Math.min(MAX_SIZE.height, Math.max(MIN_SIZE.height, height)))
  };
}

export const MAX_PROFILE_TEXT = 20_000;

// "About you" and "Meeting context" text. Returns { about, context } or null.
export function parseProfile(payload) {
  if (!payload || typeof payload !== 'object') return null;
  const { about, context } = payload;
  if (typeof about !== 'string' || typeof context !== 'string') return null;
  if (about.length > MAX_PROFILE_TEXT || context.length > MAX_PROFILE_TEXT) return null;
  return { about, context };
}

export function parseFontSize(value) {
  if (!Number.isFinite(value)) return null;
  return Math.min(FONT_RANGE.max, Math.max(FONT_RANGE.min, Math.round(value)));
}
