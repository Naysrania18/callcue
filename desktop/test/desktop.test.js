import test from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync, readFileSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { normalizeSiteUrl } from '../src/config.js';
import { findLinkArg, isSiteUrl, newState, parseLinkUrl, signInUrl, statesMatch, STATE_PATTERN } from '../src/link.js';
import { LiveSession } from '../src/live.js';
import { ServerClient, ServerError } from '../src/server.js';
import { PendingLink, TokenStore } from '../src/store.js';
import { isMode, parseFontSize, parseProfile, parseSegment, parseSize } from '../src/validate.js';
import { parseAnswer } from '../renderer/answer.js';

const TOKEN = `cc_ext_${'A1b2'.repeat(10)}_-`;
const STATE = 'abcDEF0123456789_-xyz';
const SESSION_ID = '0b5c8f2e-1d2a-4c3b-9e8f-7a6b5c4d3e2f';

test('site address is normalized and must be http(s)', () => {
  assert.equal(normalizeSiteUrl('https://callcue.example.com/'), 'https://callcue.example.com');
  assert.equal(normalizeSiteUrl(undefined), 'http://localhost:8787');
  assert.throws(() => normalizeSiteUrl('file:///etc/passwd'));
});

test('new sign-in states are random and URL-safe', () => {
  const a = newState();
  assert.match(a, STATE_PATTERN);
  assert.notEqual(a, newState());
  assert.equal(signInUrl('http://localhost:8787', a), `http://localhost:8787/app.html?link=desktop&state=${a}`);
});

test('callcue:// links are parsed strictly', () => {
  assert.deepEqual(parseLinkUrl(`callcue://link?token=${TOKEN}&state=${STATE}`), { token: TOKEN, state: STATE });
  assert.equal(parseLinkUrl(`callcue://other?token=${TOKEN}&state=${STATE}`), null);
  assert.equal(parseLinkUrl(`https://link?token=${TOKEN}&state=${STATE}`), null);
  assert.equal(parseLinkUrl(`callcue://link?token=nope&state=${STATE}`), null);
  assert.equal(parseLinkUrl(`callcue://link?token=${TOKEN}&state=short`), null);
  assert.equal(parseLinkUrl(`callcue://link?token=${TOKEN}`), null);
  assert.equal(parseLinkUrl('not a url'), null);
});

test('the link is found among the command line arguments', () => {
  assert.equal(findLinkArg(['C:\\app.exe', '--flag', 'callcue://link?x=1']), 'callcue://link?x=1');
  assert.equal(findLinkArg(['C:\\app.exe']), null);
});

test('states are compared safely', () => {
  assert.equal(statesMatch(STATE, STATE), true);
  assert.equal(statesMatch(STATE, `${STATE}x`), false);
  assert.equal(statesMatch(STATE, undefined), false);
});

test('only pages of the CallCue site may be opened externally', () => {
  const site = 'http://localhost:8787';
  assert.equal(isSiteUrl('http://localhost:8787/app.html', site), true);
  assert.equal(isSiteUrl('http://localhost:8787.evil.com/app.html', site), false);
  assert.equal(isSiteUrl('https://evil.com/?http://localhost:8787', site), false);
  assert.equal(isSiteUrl('file:///C:/Windows/System32/calc.exe', site), false);
  assert.equal(isSiteUrl('javascript:alert(1)', site), false);
});

test('audio messages are validated', () => {
  const data = new ArrayBuffer(2000);
  assert.ok(parseSegment({ data, mimeType: 'audio/webm;codecs=opus', endOfTurn: true }));
  assert.equal(parseSegment({ data, mimeType: 'text/html', endOfTurn: true }), null);
  assert.equal(parseSegment({ data, mimeType: 'audio/webm', endOfTurn: 'yes' }), null);
  assert.equal(parseSegment({ data: 'abc', mimeType: 'audio/webm', endOfTurn: true }), null);
  assert.equal(parseSegment({ data: new ArrayBuffer(0), mimeType: 'audio/webm', endOfTurn: true }), null);
  assert.equal(parseSegment({ data: new ArrayBuffer(3 * 1024 * 1024 + 1), mimeType: 'audio/webm', endOfTurn: true }), null);
  assert.equal(parseSegment(null), null);
});

test('mode, size and font messages are validated', () => {
  assert.equal(isMode('meeting'), true);
  assert.equal(isMode('interview'), true);
  assert.equal(isMode('coaching'), false);
  assert.deepEqual(parseSize({ width: 10, height: 99999 }), { width: 340, height: 1200 });
  assert.equal(parseSize({ width: 'big', height: 300 }), null);
  assert.equal(parseFontSize(100), 34);
  assert.equal(parseFontSize(NaN), null);
});

test('answers show the reply first, then bullets', () => {
  assert.deepEqual(parseAnswer('**Yes, Friday works.**\n- Fix is in review\n* QA signs off Thursday\n'), [
    { type: 'say', text: 'Yes, Friday works.' },
    { type: 'bullet', text: 'Fix is in review' },
    { type: 'bullet', text: 'QA signs off Thursday' }
  ]);
});

test('the token is stored encrypted and read back', () => {
  const dir = mkdtempSync(join(tmpdir(), 'callcue-'));
  try {
    const fake = {
      isEncryptionAvailable: () => true,
      encryptString: (text) => Buffer.from(`enc:${text}`),
      decryptString: (buffer) => buffer.toString().replace(/^enc:/, '')
    };
    const store = new TokenStore(join(dir, 'token.bin'), fake);
    assert.equal(store.load(), null);
    store.save(TOKEN);
    assert.doesNotMatch(readFileSync(join(dir, 'token.bin'), 'utf8'), /cc_ext_/);
    assert.equal(store.load(), TOKEN);
    store.clear();
    assert.equal(store.load(), null);
    assert.throws(() => new TokenStore(join(dir, 't2.bin'), { ...fake, isEncryptionAvailable: () => false }).save(TOKEN));
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

test('a waiting sign-in state expires after ten minutes', () => {
  const dir = mkdtempSync(join(tmpdir(), 'callcue-'));
  try {
    let time = 1_000_000;
    const pending = new PendingLink(join(dir, 'pending.json'), { now: () => time });
    assert.equal(pending.peek(), null);
    pending.save(STATE);
    assert.equal(pending.peek(), STATE);
    time += 11 * 60 * 1000;
    assert.equal(pending.peek(), null);
    pending.save(STATE);
    pending.clear();
    assert.equal(pending.peek(), null);
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

/* ---------- Server client and live session ---------- */

function streamOf(...parts) {
  const encoder = new TextEncoder();
  return new Response(new ReadableStream({
    start(controller) {
      parts.forEach((part) => controller.enqueue(encoder.encode(part)));
      controller.close();
    }
  }));
}

function makeClient(handlers) {
  const calls = [];
  const fetchImpl = async (url, init) => {
    const path = new URL(url).pathname;
    calls.push({ path, init });
    return handlers[path](init);
  };
  const client = new ServerClient({ siteUrl: 'http://site.test', getToken: () => TOKEN, fetchImpl });
  return { client, calls };
}

function makeSession(client, extra = {}) {
  const events = [];
  const session = new LiveSession({
    client,
    sessionId: SESSION_ID,
    mode: 'meeting',
    expiresAt: Date.now() + 3_600_000,
    emit: (event) => events.push(event),
    ...extra
  });
  return { session, events };
}

const SEGMENT = { audio: Buffer.alloc(2000), mimeType: 'audio/webm', endOfTurn: true };

test('requests carry the bearer token and server errors keep their code', async () => {
  const { client, calls } = makeClient({
    '/api/me': () => Response.json({ email: 'a@b.c' }),
    '/api/sessions': () => Response.json({ error: { code: 'no_credits', message: 'No sessions left.' } }, { status: 402 })
  });
  assert.deepEqual(await client.me(), { email: 'a@b.c' });
  assert.equal(calls[0].init.headers.authorization, `Bearer ${TOKEN}`);
  await assert.rejects(client.startSession(), (err) => err instanceof ServerError && err.code === 'no_credits' && err.status === 402);
  const signedOut = new ServerClient({ siteUrl: 'http://site.test', getToken: () => null, fetchImpl: fetch });
  await assert.rejects(signedOut.me(), (err) => err.code === 'not_signed_in');
});

test('a spoken question is transcribed, answered with the chosen mode and streamed', async () => {
  const { client, calls } = makeClient({
    [`/api/sessions/${SESSION_ID}/transcribe`]: () => Response.json({ text: 'When can we ship?' }),
    [`/api/sessions/${SESSION_ID}/answer`]: () => streamOf('We can ship Friday.\n', '- QA signs off first')
  });
  const { session, events } = makeSession(client);
  await session.handleSegment(SEGMENT);
  await new Promise((resolve) => setTimeout(resolve, 20));
  const types = events.map((event) => event.type);
  assert.deepEqual(types.filter((type) => type !== 'status'), ['transcript', 'answer-start', 'answer-delta', 'answer-delta', 'answer-done']);
  assert.equal(events.filter((event) => event.type === 'answer-delta').map((event) => event.text).join(''), 'We can ship Friday.\n- QA signs off first');
  const answerCall = calls.find((call) => call.path.endsWith('/answer'));
  assert.deepEqual(JSON.parse(answerCall.init.body), { latest: 'When can we ship?', earlier: '', mode: 'meeting' });
  assert.equal(calls.find((call) => call.path.endsWith('/transcribe')).init.headers['content-type'], 'audio/webm');
  await session.end('user');
});

test('a SKIP reply (empty answer) shows nothing', async () => {
  const { client } = makeClient({
    [`/api/sessions/${SESSION_ID}/transcribe`]: () => Response.json({ text: 'Can you hear me?' }),
    [`/api/sessions/${SESSION_ID}/answer`]: () => new Response('')
  });
  const { session, events } = makeSession(client);
  await session.handleSegment(SEGMENT);
  await new Promise((resolve) => setTimeout(resolve, 20));
  assert.equal(events.some((event) => event.type === 'answer-start'), false);
  assert.equal(events.at(-1).state, 'listening');
  await session.end('user');
});

test('session-ending server codes end the session without calling /end', async () => {
  for (const code of ['ended', 'expired', 'not_found', 'limit']) {
    const { client, calls } = makeClient({
      [`/api/sessions/${SESSION_ID}/transcribe`]: () => Response.json({ error: { code, message: 'x' } }, { status: 409 })
    });
    const ended = [];
    const { session, events } = makeSession(client, { onEnded: (s) => ended.push(s) });
    await session.handleSegment(SEGMENT);
    assert.deepEqual(events.at(-1), { type: 'ended', reason: code, refunded: false });
    assert.equal(ended.length, 1);
    assert.equal(calls.some((call) => call.path.endsWith('/end')), false);
  }
});

test('other errors keep the session running', async () => {
  const { client } = makeClient({
    [`/api/sessions/${SESSION_ID}/transcribe`]: () => Response.json({ error: { code: 'busy', message: 'Busy.' } }, { status: 429 })
  });
  const { session, events } = makeSession(client);
  await session.handleSegment(SEGMENT);
  assert.deepEqual(events.filter((event) => event.type === 'error'), [{ type: 'error', message: 'Busy.' }]);
  assert.equal(session.ending, false);
  await session.end('user');
});

test('ending a session tells the server once and reports a refund', async () => {
  const { client, calls } = makeClient({
    [`/api/sessions/${SESSION_ID}/end`]: () => Response.json({ refunded: true })
  });
  const { session, events } = makeSession(client);
  assert.deepEqual(await session.end('user'), { reason: 'user', refunded: true });
  assert.equal(await session.end('user'), null);
  assert.equal(calls.filter((call) => call.path.endsWith('/end')).length, 1);
  assert.deepEqual(events.at(-1), { type: 'ended', reason: 'user', refunded: true });
});

test('a session ends by itself when its time is up', async () => {
  const { client } = makeClient({});
  const { session, events } = makeSession(client, { expiresAt: Date.now() + 10 });
  await new Promise((resolve) => setTimeout(resolve, 40));
  assert.equal(session.ending, true);
  assert.deepEqual(events.at(-1), { type: 'ended', reason: 'expired', refunded: false });
});

test('the profile text is validated and saved with the token', async () => {
  assert.deepEqual(parseProfile({ about: 'QA lead', context: '' }), { about: 'QA lead', context: '' });
  assert.equal(parseProfile({ about: 'x'.repeat(20_001), context: '' }), null);
  assert.equal(parseProfile({ about: 1, context: '' }), null);
  assert.equal(parseProfile(null), null);
  const { client, calls } = makeClient({ '/api/profile': () => Response.json({ cv: 'QA lead' }) });
  await client.saveProfile({ about: 'QA lead', context: 'Sprint review' });
  assert.equal(calls[0].init.method, 'PUT');
  assert.equal(calls[0].init.headers.authorization, `Bearer ${TOKEN}`);
  assert.deepEqual(JSON.parse(calls[0].init.body), { cv: 'QA lead', jobDescription: 'Sprint review' });
});
