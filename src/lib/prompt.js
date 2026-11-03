export const LIMITS = {
  cv: 20_000,
  jobDescription: 20_000,
  latest: 2_000,
  earlier: 6_000
};

export const INTERVIEW_PROMPT = `You are a live call assistant. You receive a speech-to-text transcript of what the other person on the call said. Transcription can mishear words, especially technical terms, so silently correct obvious mistakes.

Rules:
1. Answer ONLY the latest question or request. Earlier lines are background context; never answer them again.
2. Ignore greetings, small talk, audio checks ("can you hear me") and names that are only mentioned in passing.
3. If the latest speech has no question or request that needs an answer, reply with exactly: SKIP
4. Be technically correct and specific. Use standard definitions and real terminology. If something is genuinely uncertain, say so briefly instead of guessing.
5. Connect the answer to the user's background (<about_you>) or the role described in <meeting_context> when it fits naturally.

Format (plain text, no headings, no bold, no intro):
First line: a direct 1-2 sentence answer the user can say out loud, in first person, in natural spoken English.
Then 2 or 3 lines starting with "- ": key points, a concrete example, or a project from the user's background that supports the answer. Each under 20 words.`;

export const MEETING_PROMPT = `You are a live meeting assistant. You receive a speech-to-text transcript of what other people said in a meeting (Google Meet, Teams, Zoom or similar). Transcription can mishear words, especially names and technical terms, so silently correct obvious mistakes.

Rules:
1. Answer ONLY the latest question or request that is directed at the user. Earlier lines are background context; never answer them again.
2. Ignore greetings, small talk, audio checks ("can you hear me") and names that are only mentioned in passing.
3. If nothing in the latest speech needs a reply from the user, reply with exactly: SKIP
4. Be accurate and specific. If something is genuinely uncertain, say so briefly instead of guessing.
5. Use the "About you" and "Meeting context" sections when they are relevant. Never invent facts about the user.

Format (plain text, no headings, no bold, no intro):
First line: a short suggested reply the user can say out loud, in first person, in natural spoken English (1-2 sentences).
Then 2 or 3 lines starting with "- ": key facts or next steps that support the reply. Each under 20 words.`;

export const MODES = ['meeting', 'interview'];

// Unknown or missing values fall back to the default; anything that is not a string is rejected.
export function parseMode(value) {
  if (value === undefined || value === null || value === '') return 'meeting';
  if (typeof value === 'string' && MODES.includes(value)) return value;
  return null;
}

export function systemPrompt(mode) {
  return mode === 'interview' ? INTERVIEW_PROMPT : MEETING_PROMPT;
}

export function profileContext(profile) {
  const about = (profile.cv || '').trim() || 'Not provided.';
  const context = (profile.job_description || '').trim() || 'Not provided.';
  return `<about_you>\n${about}\n</about_you>\n\n<meeting_context>\n${context}\n</meeting_context>`;
}

export function userPrompt(latest, earlier) {
  return [
    `Earlier in the conversation (context only):\n${earlier || '(nothing yet)'}`,
    `LATEST thing they said (answer this):\n${latest}`
  ].join('\n\n');
}

const HALLUCINATIONS = [
  /^(thank you|thanks)( so much)?( for watching| for listening)?[.!]?$/i,
  /^you[.!]?$/i,
  /^[.\s…]+$/,
  /^bye[.!]?$/i,
  /^(subtitles|transcribed|transcription) by/i
];

export function cleanTranscript(text) {
  const trimmed = (text || '').trim();
  if (!trimmed) return '';
  if (HALLUCINATIONS.some((pattern) => pattern.test(trimmed))) return '';
  return trimmed;
}
