import { readFileSync } from 'node:fs';

const DEFAULT_SITE_URL = 'http://localhost:8787';

// Returns the site address without a trailing slash, or throws if it is not an http(s) address.
export function normalizeSiteUrl(value) {
  const url = new URL(typeof value === 'string' && value.trim() ? value.trim() : DEFAULT_SITE_URL);
  if (url.protocol !== 'https:' && url.protocol !== 'http:') throw new Error('SITE_URL must start with http:// or https://');
  return url.origin + url.pathname.replace(/\/+$/, '');
}

export function loadConfig(file) {
  let raw = {};
  try {
    raw = JSON.parse(readFileSync(file, 'utf8'));
  } catch {
    // A missing or broken file falls back to the local development address.
  }
  return { siteUrl: normalizeSiteUrl(raw.SITE_URL) };
}
