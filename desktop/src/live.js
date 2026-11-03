// One live session: sends each spoken segment to the server, keeps the transcript and streams answers.
// Ported from the Chrome extension's offscreen.js; the window only records audio and shows events.

export const SESSION_END_CODES = new Set(['ended', 'expired', 'not_found', 'limit']);
const CONTEXT_LINES = 12;

export class LiveSession {
  constructor({ client, sessionId, mode, expiresAt, emit, onEnded = () => {}, now = Date.now }) {
    this.client = client;
    this.sessionId = sessionId;
    this.mode = mode;
    this.expiresAt = expiresAt;
    this.emit = emit;
    this.onEnded = onEnded;
    this.transcript = [];
    this.answeredCount = 0;
    this.queue = Promise.resolve();
    this.abort = null;
    this.answerId = 0;
    this.ending = false;
    this.expiryTimer = setTimeout(() => this.end('expired'), Math.max(0, expiresAt - now()));
  }

  speech() {
    if (!this.ending) this.emit({ type: 'status', state: 'hearing' });
  }

  // One transcription at a time keeps the transcript in spoken order.
  handleSegment({ audio, mimeType, endOfTurn }) {
    if (this.ending) return;
    this.queue = this.queue.then(async () => {
      if (this.ending) return;
      try {
        if (endOfTurn) this.emit({ type: 'status', state: 'thinking' });
        const text = await this.client.transcribe(this.sessionId, audio, mimeType);
        if (this.ending) return;
        if (text) {
          this.transcript.push(text);
          this.emit({ type: 'transcript', text });
        }
        if (endOfTurn && this.transcript.length > this.answeredCount) this.answer();
        else if (endOfTurn) this.emit({ type: 'status', state: 'listening' });
      } catch (err) {
        this.handleError(err);
      }
    });
    return this.queue;
  }

  handleError(err) {
    if (this.ending || err.name === 'AbortError') return;
    if (SESSION_END_CODES.has(err.code)) {
      this.end(err.code);
      return;
    }
    this.emit({ type: 'error', message: err.message });
    this.emit({ type: 'status', state: 'listening' });
  }

  async answer() {
    const latest = this.transcript.slice(this.answeredCount).join(' ');
    const earlier = this.transcript.slice(Math.max(0, this.answeredCount - CONTEXT_LINES), this.answeredCount).join('\n');
    this.answeredCount = this.transcript.length;

    this.abort?.abort();
    const controller = new AbortController();
    this.abort = controller;
    const id = ++this.answerId;

    try {
      const response = await this.client.answer(this.sessionId, { latest, earlier, mode: this.mode }, controller.signal);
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
          this.emit({ type: 'answer-start', id });
        }
        this.emit({ type: 'answer-delta', id, text });
      }
      if (started) this.emit({ type: 'answer-done', id });
    } catch (err) {
      this.handleError(err);
    } finally {
      if (this.abort === controller) {
        this.abort = null;
        if (!this.ending) this.emit({ type: 'status', state: 'listening' });
      }
    }
  }

  // Ends the session once. When the server already ended it, there is nothing to tell the server.
  async end(reason = 'user') {
    if (this.ending) return null;
    this.ending = true;
    clearTimeout(this.expiryTimer);
    this.abort?.abort();
    let refunded = false;
    if (!SESSION_END_CODES.has(reason)) {
      try {
        refunded = Boolean((await this.client.endSession(this.sessionId)).refunded);
      } catch {
        refunded = false;
      }
    }
    this.emit({ type: 'ended', reason, refunded });
    this.onEnded(this);
    return { reason, refunded };
  }
}
