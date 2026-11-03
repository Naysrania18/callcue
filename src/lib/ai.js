import { HttpError } from './http.js';
import { readSSE } from './sse.js';
import { cleanTranscript } from './prompt.js';

const GROQ_URL = 'https://api.groq.com/openai/v1';
const ANTHROPIC_URL = 'https://api.anthropic.com/v1/messages';

const FILE_NAMES = {
  'audio/webm': 'speech.webm',
  'audio/ogg': 'speech.ogg',
  'audio/mp4': 'speech.mp4',
  'audio/mpeg': 'speech.mp3',
  'audio/wav': 'speech.wav'
};

export function audioFileName(mimeType) {
  const base = (mimeType || '').split(';')[0].trim().toLowerCase();
  return FILE_NAMES[base] || null;
}

export async function transcribe(env, audio, mimeType) {
  const fileName = audioFileName(mimeType);
  if (!fileName) throw new HttpError(415, 'bad_audio', 'Unsupported audio format.');

  const form = new FormData();
  form.append('file', new Blob([audio], { type: mimeType }), fileName);
  form.append('model', env.WHISPER_MODEL || 'whisper-large-v3-turbo');
  form.append('response_format', 'json');
  form.append('temperature', '0');
  if (env.WHISPER_LANGUAGE) form.append('language', env.WHISPER_LANGUAGE);

  const response = await fetch(`${GROQ_URL}/audio/transcriptions`, {
    method: 'POST',
    headers: { authorization: `Bearer ${env.GROQ_API_KEY}` },
    body: form
  });
  if (!response.ok) {
    console.error('Transcription failed', response.status, await response.text().catch(() => ''));
    if (response.status === 429) throw new HttpError(429, 'busy', 'Transcription is busy. The next sentence will try again.');
    throw new HttpError(502, 'transcription_failed', 'Could not transcribe that part of the call.');
  }
  const data = await response.json();
  return cleanTranscript(data.text);
}

async function startAnthropic(env, { system, context, prompt }) {
  const response = await fetch(ANTHROPIC_URL, {
    method: 'POST',
    headers: {
      'content-type': 'application/json',
      'x-api-key': env.ANTHROPIC_API_KEY,
      'anthropic-version': '2023-06-01'
    },
    body: JSON.stringify({
      model: env.ANTHROPIC_MODEL || 'claude-haiku-5-5',
      max_tokens: 400,
      temperature: 0.2,
      stream: true,
      system: [
        { type: 'text', text: system },
        // The profile context repeats for every answer in a session, so cache them.
        { type: 'text', text: context, cache_control: { type: 'ephemeral' } }
      ],
      messages: [{ role: 'user', content: prompt }]
    })
  });
  if (!response.ok) {
    throw new Error(`Anthropic ${response.status}: ${await response.text().catch(() => '')}`);
  }
  return (async function* chunks() {
    for await (const event of readSSE(response.body)) {
      if (event.type === 'content_block_delta' && event.delta?.type === 'text_delta') yield event.delta.text;
      else if (event.type === 'error') throw new Error(event.error?.message || 'Anthropic stream error');
    }
  })();
}

async function startGroq(env, { system, context, prompt }) {
  const model = env.GROQ_ANSWER_MODEL || 'openai/gpt-oss-120b';
  const body = {
    model,
    temperature: 0.2,
    stream: true,
    max_completion_tokens: 1024,
    messages: [
      { role: 'system', content: `${system}\n\n${context}` },
      { role: 'user', content: prompt }
    ]
  };
  if (model.startsWith('openai/gpt-oss')) {
    body.reasoning_effort = 'low';
    body.include_reasoning = false;
  }
  const response = await fetch(`${GROQ_URL}/chat/completions`, {
    method: 'POST',
    headers: { 'content-type': 'application/json', authorization: `Bearer ${env.GROQ_API_KEY}` },
    body: JSON.stringify(body)
  });
  if (!response.ok) {
    throw new Error(`Groq ${response.status}: ${await response.text().catch(() => '')}`);
  }
  return (async function* chunks() {
    for await (const event of readSSE(response.body)) {
      if (event.error) throw new Error(event.error.message || 'Groq stream error');
      const text = event.choices?.[0]?.delta?.content;
      if (text) yield text;
    }
  })();
}

const PROVIDERS = { anthropic: startAnthropic, groq: startGroq };

export function providerOrder(env) {
  const primary = env.ANSWER_PROVIDER === 'anthropic' ? 'anthropic' : 'groq';
  const order = [primary];
  if (primary === 'anthropic' && env.GROQ_API_KEY) order.push('groq');
  if (primary === 'groq' && env.ANTHROPIC_API_KEY) order.push('anthropic');
  return order;
}

// Streams plain text. A reply of exactly "SKIP" (no question to answer) becomes an empty body.
export function textStream(chunks) {
  const encoder = new TextEncoder();
  let pending = '';
  let started = false;
  return new ReadableStream({
    async pull(controller) {
      try {
        while (true) {
          const { value, done } = await chunks.next();
          if (done) {
            if (!started && pending.trim()) controller.enqueue(encoder.encode(pending.trimStart()));
            controller.close();
            return;
          }
          if (!value) continue;
          if (started) {
            controller.enqueue(encoder.encode(value));
            return;
          }
          pending += value;
          const trimmed = pending.trim();
          if (trimmed.length >= 4) {
            if (trimmed.toUpperCase().startsWith('SKIP')) {
              await chunks.return?.();
              controller.close();
              return;
            }
            started = true;
            controller.enqueue(encoder.encode(pending.trimStart()));
            return;
          }
        }
      } catch (err) {
        console.error('Answer stream failed', err);
        controller.error(err);
      }
    },
    async cancel() {
      await chunks.return?.();
    }
  });
}

export async function answerStream(env, input) {
  for (const name of providerOrder(env)) {
    try {
      const chunks = await PROVIDERS[name](env, input);
      return textStream(chunks);
    } catch (err) {
      console.error(`Answer provider ${name} failed`, err.message);
    }
  }
  throw new HttpError(503, 'ai_busy', 'The answer service is busy. The next question will try again.');
}
