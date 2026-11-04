import test from 'node:test';
import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';

const page = (name) => readFile(new URL(`../public/${name}`, import.meta.url), 'utf8');

test('site pages talk about sessions and meetings, not interviews', async () => {
  for (const name of ['index.html', 'app.html', 'privacy.html', 'terms.html']) {
    const html = await page(name);
    // The only allowed mention is the "Interview" mode choice on the app page.
    const text = html.replace(/<label class="mode-option">.*?<\/label>/g, '');
    assert.doesNotMatch(text, /interview/i, name);
  }
});

test('the setup screen asks for About you and Meeting context', async () => {
  const html = await page('app.html');
  assert.match(html, /<h2>About you<\/h2>/);
  assert.match(html, /<h2>Meeting context<\/h2>/);
  assert.doesNotMatch(html, /Paste your CV|job description/i);
  assert.doesNotMatch(html, /id="cvError"/);
});

test('the app page offers Meeting (default) and Interview modes', async () => {
  const html = await page('app.html');
  assert.match(html, /name="mode" value="meeting" checked/);
  assert.match(html, /name="mode" value="interview"/);
  assert.match(html, />Start session</);
});

test('the website sends the chosen mode with each answer request', async () => {
  const js = await page('js/app.js');
  assert.match(js, /json: \{ latest, earlier, mode: session\.mode \}/);
});

test('the desktop sign-in link is wired into the app page', async () => {
  const html = await page('app.html');
  assert.match(html, /data-view="desktop"/);
  assert.match(html, /Return to the CallCue app/);
  const js = await page('js/app.js');
  assert.match(js, /STATE_PATTERN = \/\^\[A-Za-z0-9_-\]\{16,128\}\$\//);
  assert.match(js, /callcue:\/\/link\?token=\$\{encodeURIComponent\(token\)\}&state=\$\{encodeURIComponent\(state\)\}/);
  assert.match(js, /target === 'desktop' \? state : ''/);
});

test('the download page has no inline scripts or styles and is linked from the site', async () => {
  const html = await page('download.html');
  assert.doesNotMatch(html, /<script(?![^>]*\bsrc=)/i);
  assert.doesNotMatch(html, /\sstyle=|<style/i);
  assert.match(html, /Download for Windows/);
  assert.match(html, /Download for Mac/);
  assert.match(html, /right-click <strong>CallCue<\/strong>/);
  assert.match(html, /More info<\/strong>, then <strong>Run anyway/);
  assert.match(html, /only the meeting tab or one window/);
  assert.match(await page('index.html'), /href="\/download\.html"/);
  assert.match(await page('app.html'), /href="\/download\.html"/);
});

test('the Mac app handles the callcue:// sign-in link', async () => {
  const main = await readFile(new URL('../desktop/main.js', import.meta.url), 'utf8');
  assert.match(main, /app\.on\('open-url'/);
});

test('the extension only trusts the CallCue site, not every workers.dev site', async () => {
  const manifest = await readFile(new URL('../extension/manifest.json', import.meta.url), 'utf8');
  assert.doesNotMatch(manifest, /\*\.workers\.dev/);
  const config = await readFile(new URL('../extension/config.js', import.meta.url), 'utf8');
  const site = config.match(/SITE_URL = '([^']+)'/)[1];
  assert.ok(manifest.includes(`${site}/*`), 'manifest must list the site address from config.js');
});
