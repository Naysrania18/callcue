import { mkdirSync, readFileSync, writeFileSync, rmSync } from 'node:fs';
import { dirname } from 'node:path';

const PENDING_LIFETIME_MS = 10 * 60 * 1000;

function readJson(file) {
  try {
    return JSON.parse(readFileSync(file, 'utf8'));
  } catch {
    return null;
  }
}

function writeJson(file, value) {
  mkdirSync(dirname(file), { recursive: true });
  writeFileSync(file, JSON.stringify(value), { mode: 0o600 });
}

// The sign-in token, encrypted with the operating system's secure storage (Electron safeStorage).
export class TokenStore {
  constructor(file, safeStorage) {
    this.file = file;
    this.safe = safeStorage;
  }

  load() {
    if (!this.safe.isEncryptionAvailable()) return null;
    const saved = readJson(this.file);
    if (!saved || typeof saved.data !== 'string') return null;
    try {
      return this.safe.decryptString(Buffer.from(saved.data, 'base64'));
    } catch {
      return null;
    }
  }

  save(token) {
    if (!this.safe.isEncryptionAvailable()) throw new Error('Secure storage is not available on this computer.');
    writeJson(this.file, { data: this.safe.encryptString(token).toString('base64') });
  }

  clear() {
    rmSync(this.file, { force: true });
  }
}

// The random state of a sign-in that is waiting for the browser to come back.
export class PendingLink {
  constructor(file, { now = Date.now } = {}) {
    this.file = file;
    this.now = now;
  }

  save(state) {
    writeJson(this.file, { state, createdAt: this.now() });
  }

  // Returns the state that is waiting, or null if there is none or it is too old.
  peek() {
    const saved = readJson(this.file);
    if (!saved || typeof saved.state !== 'string' || !Number.isFinite(saved.createdAt)) return null;
    return this.now() - saved.createdAt <= PENDING_LIFETIME_MS ? saved.state : null;
  }

  clear() {
    rmSync(this.file, { force: true });
  }
}

export class JsonStore {
  constructor(file) {
    this.file = file;
  }

  read() {
    const value = readJson(this.file);
    return value && typeof value === 'object' && !Array.isArray(value) ? value : {};
  }

  write(value) {
    writeJson(this.file, value);
  }
}
