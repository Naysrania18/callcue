import { HttpError, json, errorResponse, readJson, readBytes, cleanText } from './lib/http.js';
import { requireUser, rpc, deleteAuthUser, bearerToken, forgetToken, sha256Hex, newExtensionToken } from './lib/supabase.js';
import { LIMITS, profileContext, userPrompt, parseMode, systemPrompt } from './lib/prompt.js';
import { transcribe, answerStream, audioFileName } from './lib/ai.js';
import { availablePacks, createCheckout, verifySignature, parseOrderEvent } from './lib/payments.js';

const MAX_AUDIO_BYTES = 3 * 1024 * 1024;
const UUID = '[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}';

const SESSION_ERRORS = {
  not_found: [404, 'This session was not found.'],
  ended: [409, 'This session has ended.'],
  expired: [409, 'Time is up for this session.'],
  limit: [429, 'This session reached its usage limit.'],
  no_credits: [402, 'You have no sessions left. Buy one to continue.'],
  no_profile: [404, 'Finish setting up your profile first.']
};

function sessionError(code) {
  const [status, message] = SESSION_ERRORS[code] || [400, 'That session action is not allowed.'];
  return new HttpError(status, code, message);
}

function publicProfile(profile, env) {
  return {
    email: profile.email || '',
    cv: profile.cv || '',
    jobDescription: profile.job_description || '',
    freeInterviewAvailable: !profile.free_interview_used,
    credits: profile.credits || 0,
    packs: Object.keys(availablePacks(env))
  };
}

async function loadProfile(env, user) {
  return rpc(env, 'get_or_create_profile', { p_user: user.id, p_email: user.email });
}

async function useSession(env, user, sessionId, kind) {
  const result = await rpc(env, 'use_session', { p_user: user.id, p_session: sessionId, p_kind: kind });
  if (!result?.ok) throw sessionError(result?.error);
  return result;
}

// The installer is hosted elsewhere (for example GitHub Releases). Only a web address is passed on.
function downloadUrl(value) {
  try {
    const url = new URL(value);
    return url.protocol === 'https:' || ['localhost', '127.0.0.1'].includes(url.hostname) ? url.href : '';
  } catch {
    return '';
  }
}

const routes = [
  ['GET', /^\/api\/config$/, async (_request, env) => json({
    supabaseUrl: env.SUPABASE_URL,
    supabaseAnonKey: env.SUPABASE_ANON_KEY,
    desktopDownloadUrl: downloadUrl(env.DESKTOP_DOWNLOAD_URL),
    desktopDownloadUrlMac: downloadUrl(env.DESKTOP_DOWNLOAD_URL_MAC)
  })],

  ['GET', /^\/api\/me$/, async (request, env) => {
    const user = await requireUser(request, env);
    return json(publicProfile(await loadProfile(env, user), env));
  }],

  ['PUT', /^\/api\/profile$/, async (request, env) => {
    const user = await requireUser(request, env);
    const body = await readJson(request, 100 * 1024);
    await loadProfile(env, user);
    const profile = await rpc(env, 'update_profile', {
      p_user: user.id,
      p_cv: cleanText(body.cv, LIMITS.cv),
      p_job: cleanText(body.jobDescription, LIMITS.jobDescription)
    });
    return json(publicProfile(profile, env));
  }],

  ['DELETE', /^\/api\/account$/, async (request, env) => {
    const user = await requireUser(request, env);
    await deleteAuthUser(env, user.id);
    return json({ ok: true });
  }],

  ['POST', /^\/api\/sessions$/, async (request, env) => {
    const user = await requireUser(request, env);
    await loadProfile(env, user);
    const result = await rpc(env, 'start_session', { p_user: user.id });
    if (!result?.ok) throw sessionError(result?.error);
    const session = result.session;
    return json({ sessionId: session.id, kind: session.kind, expiresAt: session.expires_at }, 201);
  }],

  ['POST', new RegExp(`^/api/sessions/(${UUID})/transcribe$`), async (request, env, [sessionId]) => {
    const user = await requireUser(request, env);
    const mimeType = request.headers.get('content-type');
    if (!audioFileName(mimeType)) throw new HttpError(415, 'bad_audio', 'Unsupported audio format.');
    const audio = await readBytes(request, MAX_AUDIO_BYTES);
    if (audio.byteLength < 500) return json({ text: '' });
    await useSession(env, user, sessionId, 'transcribe');
    const text = await transcribe(env, audio, mimeType);
    return json({ text });
  }],

  ['POST', new RegExp(`^/api/sessions/(${UUID})/answer$`), async (request, env, [sessionId]) => {
    const user = await requireUser(request, env);
    const body = await readJson(request, 32 * 1024);
    const latest = cleanText(body.latest, LIMITS.latest);
    const earlier = cleanText(body.earlier, LIMITS.earlier);
    const mode = parseMode(body.mode);
    if (!mode) throw new HttpError(400, 'bad_mode', 'Mode must be "meeting" or "interview".');
    if (!latest) throw new HttpError(400, 'empty_question', 'There is nothing to answer yet.');
    const session = await useSession(env, user, sessionId, 'answer');
    const stream = await answerStream(env, {
      system: systemPrompt(mode),
      context: profileContext(session),
      prompt: userPrompt(latest, earlier)
    });
    return new Response(stream, {
      headers: {
        'content-type': 'text/plain; charset=utf-8',
        'cache-control': 'no-store',
        'x-content-type-options': 'nosniff'
      }
    });
  }],

  ['POST', new RegExp(`^/api/sessions/(${UUID})/end$`), async (request, env, [sessionId]) => {
    const user = await requireUser(request, env);
    const result = await rpc(env, 'end_session', { p_user: user.id, p_session: sessionId });
    if (!result?.ok) throw sessionError(result?.error);
    return json({ refunded: Boolean(result.refunded) });
  }],

  ['POST', /^\/api\/extension\/link$/, async (request, env) => {
    const user = await requireUser(request, env);
    if (user.viaExtension) throw new HttpError(403, 'forbidden', 'Sign in on the website to connect the extension.');
    await loadProfile(env, user);
    const token = newExtensionToken();
    await rpc(env, 'create_extension_token', { p_user: user.id, p_hash: await sha256Hex(token) });
    return json({ token }, 201);
  }],

  ['POST', /^\/api\/extension\/unlink$/, async (request, env) => {
    const user = await requireUser(request, env);
    if (user.viaExtension) {
      const token = bearerToken(request);
      await rpc(env, 'revoke_extension_token', { p_hash: await sha256Hex(token) });
      forgetToken(token);
    }
    return json({ ok: true });
  }],

  ['POST', /^\/api\/checkout$/, async (request, env) => {
    const user = await requireUser(request, env);
    const body = await readJson(request, 4 * 1024);
    await loadProfile(env, user);
    const origin = new URL(request.url).origin;
    const url = await createCheckout(env, user, body.pack || 'single', origin);
    return json({ url });
  }],

  ['POST', /^\/api\/webhooks\/lemonsqueezy$/, async (request, env) => {
    const raw = await readBytes(request, 256 * 1024);
    const valid = await verifySignature(raw, request.headers.get('x-signature'), env.LS_WEBHOOK_SECRET);
    if (!valid) throw new HttpError(401, 'bad_signature', 'Invalid signature.');
    let payload;
    try {
      payload = JSON.parse(new TextDecoder().decode(raw));
    } catch {
      throw new HttpError(400, 'bad_json', 'Invalid JSON.');
    }
    const event = parseOrderEvent(env, payload);
    if (!event) return json({ ok: true, ignored: true });
    if (event.type === 'refund') {
      await rpc(env, 'refund_purchase', { p_order: event.orderId });
    } else {
      await rpc(env, 'add_purchase', {
        p_order: event.orderId,
        p_user: event.userId,
        p_credits: event.credits,
        p_amount: event.amountCents,
        p_currency: event.currency
      });
    }
    return json({ ok: true });
  }]
];

const REQUIRED_SETTINGS = ['SUPABASE_URL', 'SUPABASE_ANON_KEY', 'SUPABASE_SERVICE_KEY', 'GROQ_API_KEY'];

function checkSettings(env, url) {
  const missing = REQUIRED_SETTINGS.filter((name) => {
    const value = env[name];
    return typeof value !== 'string' || !value.trim() || /^YOUR[-_]/i.test(value) || value.includes('YOUR-PROJECT');
  });
  if (!missing.length) return;
  console.error(`Server setup is incomplete. Missing or placeholder settings: ${missing.join(', ')}`);
  const local = ['localhost', '127.0.0.1'].includes(url.hostname);
  throw new HttpError(
    500,
    'server_not_configured',
    local
      ? `Server setup is incomplete. Missing: ${missing.join(', ')}. Add secrets to .dev.vars and public values to wrangler.jsonc, then restart npm run dev.`
      : 'The service is not set up yet. Try again later.'
  );
}

export async function handleApi(request, env) {
  try {
    const url = new URL(request.url);
    checkSettings(env, url);
    const { pathname } = url;
    const matching = routes.filter(([, pattern]) => pattern.test(pathname));
    if (!matching.length) throw new HttpError(404, 'not_found', 'Not found.');
    const route = matching.find(([method]) => method === request.method);
    if (!route) throw new HttpError(405, 'method_not_allowed', 'Method not allowed.');
    const params = pathname.match(route[1]).slice(1);
    return await route[2](request, env, params);
  } catch (err) {
    return errorResponse(err);
  }
}
