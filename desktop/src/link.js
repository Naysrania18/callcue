import { randomBytes, timingSafeEqual } from 'node:crypto';

export const PROTOCOL = 'callcue';
export const STATE_PATTERN = /^[A-Za-z0-9_-]{16,128}$/;
export const TOKEN_PATTERN = /^cc_ext_[A-Za-z0-9_-]{20,200}$/;

export function newState() {
  return randomBytes(24).toString('base64url');
}

export function signInUrl(siteUrl, state) {
  return `${siteUrl}/app.html?link=desktop&state=${encodeURIComponent(state)}`;
}

export function findLinkArg(argv) {
  return (argv || []).find((arg) => typeof arg === 'string' && arg.toLowerCase().startsWith(`${PROTOCOL}://`)) || null;
}

// Parses callcue://link?token=...&state=... and returns { token, state }, or null for anything else.
export function parseLinkUrl(value) {
  let url;
  try {
    url = new URL(value);
  } catch {
    return null;
  }
  if (url.protocol !== `${PROTOCOL}:` || url.hostname !== 'link') return null;
  const token = url.searchParams.get('token') || '';
  const state = url.searchParams.get('state') || '';
  if (!TOKEN_PATTERN.test(token) || !STATE_PATTERN.test(state)) return null;
  return { token, state };
}

export function statesMatch(expected, received) {
  if (typeof expected !== 'string' || typeof received !== 'string') return false;
  const a = Buffer.from(expected);
  const b = Buffer.from(received);
  return a.length === b.length && timingSafeEqual(a, b);
}

// Only pages of the CallCue site may be opened in the browser.
export function isSiteUrl(value, siteUrl) {
  try {
    const url = new URL(value);
    const site = new URL(siteUrl);
    return url.origin === site.origin && (url.protocol === 'https:' || url.protocol === 'http:');
  } catch {
    return false;
  }
}
