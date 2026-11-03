import test, { beforeEach } from 'node:test';
import assert from 'node:assert/strict';
import { handleApi } from '../src/api.js';
import { clearTokenCache } from '../src/lib/supabase.js';

const SESSION_ID = '0b5c8f2e-1d2a-4c3b-9e8f-7a6b5c4d3e2f';
const env = {
  SUPABASE_URL: 'https://db.test',
  SUPABASE_ANON_KEY: 'anon-key',
  SUPABASE_SERVICE_KEY: 'sb_secret_test',
  GROQ_API_KEY: 'gsk_test',
  ANTHROPIC_API_KEY: 'sk-ant-test',
  ANSWER_PROVIDER: 'anthropic',
  LS_API_KEY: 'ls-key',
  LS_STORE_ID: '42',
  LS_VARIANT_SINGLE: '111',
  LS_WEBHOOK_SECRET: 'webhook-secret'
};

let calls;
let rpcResults;
let providers;

function sse(events) {
  const text = events.map((event) => `data: ${typeof event === 'string' ? event : JSON.stringify(event)}\n\n`).join('');
  const bytes = new TextEncoder().encode(text);
  const stream = new ReadableStream({
    start(controller) {
      // Split into small chunks so the parser has to handle partial events.
      for (let i = 0; i < bytes.length; i += 7) controller.enqueue(bytes.slice(i, i + 7));
      controller.close();
    }
  });
  return new Response(stream, { headers: { 'content-type': 'text/event-stream' } });
}

function anthropicText(...parts) {
  return sse([
    { type: 'message_start' },
    ...parts.map((text) => ({ type: 'content_block_delta', delta: { type: 'text_delta', text } })),
    { type: 'message_stop' }
  ]);
}

function groqText(...parts) {
  return sse([...parts.map((content) => ({ choices: [{ delta: { content } }] })), '[DONE]']);
}

beforeEach(() => {
  clearTokenCache();
  calls = [];
  rpcResults = {
    get_or_create_profile: () => ({ id: 'user-1', email: 'a@b.c', cv: 'Java dev', job_description: 'QA role', free_interview_used: false, credits: 0 }),
    update_profile: (args) => ({ id: 'user-1', email: 'a@b.c', cv: args.p_cv, job_description: args.p_job, free_interview_used: false, credits: 0 }),
    start_session: () => ({ ok: true, session: { id: SESSION_ID, kind: 'free', expires_at: '2026-11-02T12:30:00Z' } }),
    use_session: (args) => (args.p_kind === 'answer' ? { ok: true, cv: 'Java dev', job_description: 'QA role' } : { ok: true }),
    end_session: () => ({ ok: true, refunded: false }),
    add_purchase: () => ({ ok: true, duplicate: false }),
    refund_purchase: () => ({ ok: true, changed: true }),
    create_extension_token: () => ({ ok: true }),
    get_extension_user: () => ({ ok: false }),
    revoke_extension_token: () => ({ ok: true })
  };
  providers = {
    anthropic: () => anthropicText('BDD means ', 'writing tests as behaviour.\n- Given-When-Then'),
    groq: () => groqText('Groq answer.'),
    whisper: () => Response.json({ text: 'What is BDD?' }),
    checkout: () => Response.json({ data: { attributes: { url: 'https://pay.test/checkout/abc' } } })
  };
  globalThis.fetch = async (input, init = {}) => {
    const url = String(input);
    calls.push({ url, init });
    if (url === `${env.SUPABASE_URL}/auth/v1/user`) {
      return init.headers.authorization === 'Bearer good-token'
        ? Response.json({ id: 'user-1', email: 'a@b.c' })
        : new Response('{}', { status: 401 });
    }
    if (url.startsWith(`${env.SUPABASE_URL}/rest/v1/rpc/`)) {
      const fn = url.split('/').pop();
      return Response.json(rpcResults[fn](JSON.parse(init.body)));
    }
    if (url.startsWith(`${env.SUPABASE_URL}/auth/v1/admin/users/`)) return Response.json({});
    if (url === 'https://api.anthropic.com/v1/messages') return providers.anthropic(init);
    if (url === 'https://api.groq.com/openai/v1/chat/completions') return providers.groq(init);
    if (url === 'https://api.groq.com/openai/v1/audio/transcriptions') return providers.whisper(init);
    if (url === 'https://api.lemonsqueezy.com/v1/checkouts') return providers.checkout(init);
    throw new Error(`Unexpected fetch: ${url}`);
  };
});

function request(method, path, { body, token = 'good-token', headers = {} } = {}) {
  const init = { method, headers: { ...headers } };
  if (token) init.headers.authorization = `Bearer ${token}`;
  if (body !== undefined) {
    if (body instanceof Uint8Array || typeof body === 'string') {
      init.body = body;
    } else {
      init.body = JSON.stringify(body);
      init.headers['content-type'] = 'application/json';
    }
  }
  return handleApi(new Request(`https://app.test${path}`, init), env);
}

async function sign(body) {
  const key = await crypto.subtle.importKey('raw', new TextEncoder().encode(env.LS_WEBHOOK_SECRET), { name: 'HMAC', hash: 'SHA-256' }, false, ['sign']);
  const sig = await crypto.subtle.sign('HMAC', key, new TextEncoder().encode(body));
  return [...new Uint8Array(sig)].map((b) => b.toString(16).padStart(2, '0')).join('');
}

function rpcCall(name) {
  const call = calls.find((c) => c.url.endsWith(`/rpc/${name}`));
  return call ? JSON.parse(call.init.body) : null;
}

test('config passes on the installer link only when it is a web address', async () => {
  const get = async (value) => {
    const res = await handleApi(new Request('https://app.test/api/config'), { ...env, DESKTOP_DOWNLOAD_URL: value });
    return (await res.json()).desktopDownloadUrl;
  };
  assert.equal(await get('https://github.com/me/callcue/releases/latest/download/CallCue-Setup.exe'), 'https://github.com/me/callcue/releases/latest/download/CallCue-Setup.exe');
  assert.equal(await get(''), '');
  assert.equal(await get(undefined), '');
  assert.equal(await get('javascript:alert(1)'), '');
  assert.equal(await get('http://evil.example/setup.exe'), '');
});

test('the desktop app token can read and save the profile', async () => {
  rpcResults.get_extension_user = () => ({ ok: true, user_id: 'user-1', email: 'a@b.c' });
  const token = 'cc_ext_testtokentesttokentesttoken';
  const me = await request('GET', '/api/me', { token });
  assert.equal(me.status, 200);
  const saved = await request('PUT', '/api/profile', { token, body: { cv: 'QA lead', jobDescription: 'Sprint review' } });
  assert.equal(saved.status, 200);
  assert.equal(rpcCall('update_profile').p_cv, 'QA lead');
});

test('rejects requests without a valid sign-in', async () => {
  const missing = await request('GET', '/api/me', { token: null });
  assert.equal(missing.status, 401);
  const bad = await request('GET', '/api/me', { token: 'bad-token' });
  assert.equal(bad.status, 401);
  assert.equal((await bad.json()).error.code, 'not_signed_in');
});

test('returns the profile in a browser-safe shape', async () => {
  const res = await request('GET', '/api/me');
  assert.equal(res.status, 200);
  assert.deepEqual(await res.json(), {
    email: 'a@b.c',
    cv: 'Java dev',
    jobDescription: 'QA role',
    freeInterviewAvailable: true,
    credits: 0,
    packs: ['single']
  });
});

test('caches sign-in checks between requests', async () => {
  await request('GET', '/api/me');
  await request('GET', '/api/me');
  assert.equal(calls.filter((c) => c.url.endsWith('/auth/v1/user')).length, 1);
});

test('saves the profile with length limits', async () => {
  const res = await request('PUT', '/api/profile', { body: { cv: `  ${'x'.repeat(25000)}`, jobDescription: 'Tester' } });
  assert.equal(res.status, 200);
  const args = rpcCall('update_profile');
  assert.equal(args.p_cv.length, 20000);
  assert.equal(args.p_job, 'Tester');
});

test('starting a session without credits returns 402', async () => {
  rpcResults.start_session = () => ({ ok: false, error: 'no_credits' });
  const res = await request('POST', '/api/sessions');
  assert.equal(res.status, 402);
  assert.equal((await res.json()).error.code, 'no_credits');
});

test('starting a session returns the session', async () => {
  const res = await request('POST', '/api/sessions');
  assert.equal(res.status, 201);
  assert.deepEqual(await res.json(), { sessionId: SESSION_ID, kind: 'free', expiresAt: '2026-11-02T12:30:00Z' });
});

test('streams a Claude answer with the profile cached in the system prompt', async () => {
  const res = await request('POST', `/api/sessions/${SESSION_ID}/answer`, { body: { latest: 'What is BDD?', earlier: 'Hello' } });
  assert.equal(res.status, 200);
  assert.equal(await res.text(), 'BDD means writing tests as behaviour.\n- Given-When-Then');
  const sent = JSON.parse(calls.find((c) => c.url.includes('anthropic')).init.body);
  assert.equal(sent.system[1].cache_control.type, 'ephemeral');
  assert.match(sent.system[1].text, /Java dev/);
  assert.match(sent.messages[0].content, /LATEST thing they said \(answer this\):\nWhat is BDD\?/);
  assert.equal(rpcCall('use_session').p_kind, 'answer');
});

test('answers default to the meeting prompt and include the profile sections', async () => {
  await request('POST', `/api/sessions/${SESSION_ID}/answer`, { body: { latest: 'Can you share the status?' } });
  const sent = JSON.parse(calls.find((c) => c.url.includes('anthropic')).init.body);
  assert.match(sent.system[0].text, /live meeting assistant/);
  assert.match(sent.system[0].text, /exactly: SKIP/);
  assert.match(sent.system[1].text, /<about_you>\nJava dev\n<\/about_you>/);
  assert.match(sent.system[1].text, /<meeting_context>\nQA role\n<\/meeting_context>/);
});

test('interview mode uses the interview prompt', async () => {
  await request('POST', `/api/sessions/${SESSION_ID}/answer`, { body: { latest: 'What is BDD?', mode: 'interview' } });
  const sent = JSON.parse(calls.find((c) => c.url.includes('anthropic')).init.body);
  assert.match(sent.system[0].text, /live call assistant/);
});

test('rejects an unknown answer mode before using the session', async () => {
  for (const mode of ['coaching', 7, ['meeting']]) {
    const res = await request('POST', `/api/sessions/${SESSION_ID}/answer`, { body: { latest: 'Hello?', mode } });
    assert.equal(res.status, 400);
    assert.equal((await res.json()).error.code, 'bad_mode');
  }
  assert.equal(rpcCall('use_session'), null);
});

test('a SKIP reply becomes an empty answer, even when split across chunks', async () => {
  providers.anthropic = () => anthropicText('SK', 'IP');
  const res = await request('POST', `/api/sessions/${SESSION_ID}/answer`, { body: { latest: 'Can you hear me?' } });
  assert.equal(res.status, 200);
  assert.equal(await res.text(), '');
});

test('short answers under four characters still come through', async () => {
  providers.anthropic = () => anthropicText('Yes.');
  const res = await request('POST', `/api/sessions/${SESSION_ID}/answer`, { body: { latest: 'Ready?' } });
  assert.equal(await res.text(), 'Yes.');
});

test('falls back to Groq when Claude is overloaded', async () => {
  providers.anthropic = () => new Response('overloaded', { status: 529 });
  const res = await request('POST', `/api/sessions/${SESSION_ID}/answer`, { body: { latest: 'What is BDD?' } });
  assert.equal(res.status, 200);
  assert.equal(await res.text(), 'Groq answer.');
  const groqBody = JSON.parse(calls.find((c) => c.url.includes('chat/completions')).init.body);
  assert.equal(groqBody.include_reasoning, false);
});

test('returns 503 when every answer provider fails', async () => {
  providers.anthropic = () => new Response('down', { status: 500 });
  providers.groq = () => new Response('down', { status: 500 });
  const res = await request('POST', `/api/sessions/${SESSION_ID}/answer`, { body: { latest: 'What is BDD?' } });
  assert.equal(res.status, 503);
  assert.equal((await res.json()).error.code, 'ai_busy');
});

test('blocks answers for an ended or expired session', async () => {
  rpcResults.use_session = () => ({ ok: false, error: 'expired' });
  const res = await request('POST', `/api/sessions/${SESSION_ID}/answer`, { body: { latest: 'What is BDD?' } });
  assert.equal(res.status, 409);
  assert.equal(calls.some((c) => c.url.includes('anthropic')), false);
});

test('rejects an empty question without spending anything', async () => {
  const res = await request('POST', `/api/sessions/${SESSION_ID}/answer`, { body: { latest: '   ' } });
  assert.equal(res.status, 400);
  assert.equal(rpcCall('use_session'), null);
});

test('transcribes audio and filters Whisper filler', async () => {
  const audio = new Uint8Array(2000);
  const ok = await request('POST', `/api/sessions/${SESSION_ID}/transcribe`, { body: audio, headers: { 'content-type': 'audio/webm;codecs=opus' } });
  assert.deepEqual(await ok.json(), { text: 'What is BDD?' });

  providers.whisper = () => Response.json({ text: ' Thank you for watching. ' });
  const filler = await request('POST', `/api/sessions/${SESSION_ID}/transcribe`, { body: audio, headers: { 'content-type': 'audio/webm' } });
  assert.deepEqual(await filler.json(), { text: '' });
});

test('rejects oversized and unsupported audio', async () => {
  const big = await request('POST', `/api/sessions/${SESSION_ID}/transcribe`, { body: new Uint8Array(3 * 1024 * 1024 + 1), headers: { 'content-type': 'audio/webm' } });
  assert.equal(big.status, 413);
  const odd = await request('POST', `/api/sessions/${SESSION_ID}/transcribe`, { body: new Uint8Array(2000), headers: { 'content-type': 'video/mp4' } });
  assert.equal(odd.status, 415);
});

test('ignores session IDs that are not UUIDs', async () => {
  const res = await request('POST', '/api/sessions/abc/answer', { body: { latest: 'x' } });
  assert.equal(res.status, 404);
});

test('ending a session reports a refund', async () => {
  rpcResults.end_session = () => ({ ok: true, refunded: true });
  const res = await request('POST', `/api/sessions/${SESSION_ID}/end`);
  assert.deepEqual(await res.json(), { refunded: true });
});

test('checkout passes the user ID to the payment page', async () => {
  const res = await request('POST', '/api/checkout', { body: { pack: 'single' } });
  assert.deepEqual(await res.json(), { url: 'https://pay.test/checkout/abc' });
  const sent = JSON.parse(calls.find((c) => c.url.includes('lemonsqueezy')).init.body);
  assert.equal(sent.data.attributes.checkout_data.custom.user_id, 'user-1');
  assert.equal(sent.data.relationships.variant.data.id, '111');
  assert.equal(sent.data.attributes.product_options.redirect_url, 'https://app.test/app.html?paid=1');
});

test('checkout rejects packs that are not configured', async () => {
  const res = await request('POST', '/api/checkout', { body: { pack: 'pack3' } });
  assert.equal(res.status, 400);
});

function orderPayload(overrides = {}) {
  return {
    meta: { event_name: 'order_created', custom_data: { user_id: 'user-1' } },
    data: {
      type: 'orders',
      id: '9001',
      attributes: {
        status: 'paid',
        total: 500,
        currency: 'EUR',
        test_mode: false,
        first_order_item: { variant_id: 111, quantity: 1 },
        ...overrides
      }
    }
  };
}

test('webhook rejects a bad signature', async () => {
  const body = JSON.stringify(orderPayload());
  const res = await request('POST', '/api/webhooks/lemonsqueezy', { token: null, body, headers: { 'x-signature': 'deadbeef' } });
  assert.equal(res.status, 401);
  assert.equal(rpcCall('add_purchase'), null);
});

test('webhook adds one session for a paid order', async () => {
  const body = JSON.stringify(orderPayload());
  const res = await request('POST', '/api/webhooks/lemonsqueezy', { token: null, body, headers: { 'x-signature': await sign(body) } });
  assert.equal(res.status, 200);
  assert.deepEqual(rpcCall('add_purchase'), { p_order: '9001', p_user: 'user-1', p_credits: 1, p_amount: 500, p_currency: 'EUR' });
});

test('webhook ignores test-mode orders unless allowed', async () => {
  const body = JSON.stringify(orderPayload({ test_mode: true }));
  const res = await request('POST', '/api/webhooks/lemonsqueezy', { token: null, body, headers: { 'x-signature': await sign(body) } });
  assert.deepEqual(await res.json(), { ok: true, ignored: true });
  assert.equal(rpcCall('add_purchase'), null);
});

test('webhook removes sessions on refund', async () => {
  const payload = orderPayload();
  payload.meta.event_name = 'order_refunded';
  const body = JSON.stringify(payload);
  await request('POST', '/api/webhooks/lemonsqueezy', { token: null, body, headers: { 'x-signature': await sign(body) } });
  assert.deepEqual(rpcCall('refund_purchase'), { p_order: '9001' });
});

test('unknown routes and wrong methods', async () => {
  assert.equal((await request('GET', '/api/nope')).status, 404);
  assert.equal((await request('DELETE', '/api/me')).status, 405);
});

test('database errors do not leak details', async () => {
  rpcResults.get_or_create_profile = () => { throw new Error('boom'); };
  globalThis.fetch = (orig => async (input, init) => {
    if (String(input).includes('/rpc/')) return new Response('secret stack trace', { status: 500 });
    return orig(input, init);
  })(globalThis.fetch);
  const res = await request('GET', '/api/me');
  assert.equal(res.status, 502);
  assert.doesNotMatch(await res.text(), /secret stack trace/);
});

test('explains missing server settings on localhost only', async () => {
  const broken = { ...env, SUPABASE_SERVICE_KEY: '' };
  const local = await handleApi(new Request('http://localhost:8787/api/me', { headers: { authorization: 'Bearer good-token' } }), broken);
  assert.equal(local.status, 500);
  assert.match((await local.json()).error.message, /SUPABASE_SERVICE_KEY/);
  const live = await handleApi(new Request('https://callcue.example/api/me', { headers: { authorization: 'Bearer good-token' } }), broken);
  assert.doesNotMatch((await live.json()).error.message, /SUPABASE_SERVICE_KEY/);
});

test('website user can link the extension and gets a token', async () => {
  const res = await request('POST', '/api/extension/link');
  assert.equal(res.status, 201);
  const { token } = await res.json();
  assert.match(token, /^cc_ext_[A-Za-z0-9_-]{43}$/);
  const stored = rpcCall('create_extension_token');
  assert.equal(stored.p_user, 'user-1');
  assert.equal(stored.p_hash.length, 64);
  assert.notEqual(stored.p_hash, token);
});

test('extension token signs requests in without calling Supabase auth', async () => {
  const token = 'cc_ext_' + 'a'.repeat(43);
  let seenHash = null;
  rpcResults.get_extension_user = (args) => {
    seenHash = args.p_hash;
    return { ok: true, user_id: 'user-1', email: 'a@b.c' };
  };
  const res = await request('GET', '/api/me', { token });
  assert.equal(res.status, 200);
  assert.equal(seenHash.length, 64);
  assert.equal(calls.some((c) => c.url.endsWith('/auth/v1/user')), false);
});

test('unknown or revoked extension tokens are rejected', async () => {
  const res = await request('GET', '/api/me', { token: 'cc_ext_' + 'b'.repeat(43) });
  assert.equal(res.status, 401);
});

test('the extension cannot create more extension tokens', async () => {
  rpcResults.get_extension_user = () => ({ ok: true, user_id: 'user-1', email: 'a@b.c' });
  const res = await request('POST', '/api/extension/link', { token: 'cc_ext_' + 'c'.repeat(43) });
  assert.equal(res.status, 403);
});

test('unlinking revokes the extension token and stops it working', async () => {
  const token = 'cc_ext_' + 'd'.repeat(43);
  let revoked = false;
  rpcResults.get_extension_user = () => (revoked ? { ok: false } : { ok: true, user_id: 'user-1', email: 'a@b.c' });
  rpcResults.revoke_extension_token = () => {
    revoked = true;
    return { ok: true };
  };
  assert.equal((await request('POST', '/api/extension/unlink', { token })).status, 200);
  assert.equal((await request('GET', '/api/me', { token })).status, 401);
});
