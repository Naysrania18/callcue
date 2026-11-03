# CallCue

A website that listens to a Google Meet or Microsoft Teams call in Chrome and shows short talking points based on the user's CV.

- **Website and server:** Cloudflare Workers (one project serves both)
- **Sign-in and database:** Supabase (Google sign-in)
- **Speech to text:** Groq Whisper
- **Answers:** Groq GPT-OSS by default, or Claude, with automatic fallback between them
- **Payments:** Lemon Squeezy (handles EU VAT for you)
- **Chrome extension:** shows answers in a transparent, draggable overlay on top of Google Meet or Teams

## Project layout

```
public/            Website: landing page, app, legal pages, styles, browser code
src/worker.js      Server entry: serves the website and the /api routes
src/api.js         API routes and checks
src/lib/           Sign-in, database, AI, payments and helpers
supabase/schema.sql  Database tables and credit rules
supabase/002_extension.sql  Extension sign-in (run after schema.sql)
extension/         The CallCue Chrome extension
test/              Automated tests for the server
```

## How interviews are counted

- Usage is counted per account with interview credits. You decide how many credits each account gets, so you can run your own copy completely free for yourself or your team.
- The server checks the session before every transcription and every answer. No valid paid session means no answer.
- Starting an interview on a second device ends the first one, so one account cannot run on several computers at once.
- If an interview ends without giving any answers, it goes back to the account automatically.
- Each interview is capped at 400 transcriptions and 150 answers to stop abuse.

## Setup

You need free accounts at Supabase, Groq, Cloudflare and Lemon Squeezy, plus Node.js 20 or newer.

### 1. Supabase

1. Create a project and choose an EU region (for example Frankfurt).
2. Open **SQL Editor**, paste all of `supabase/schema.sql` and run it.
3. Go to **Authentication → Sign In / Providers → Google** and turn it on. Follow Supabase's guide to create the Google OAuth client.
4. Go to **Authentication → URL Configuration**. Set **Site URL** to your website address and add `https://YOUR-DOMAIN/app.html` to **Redirect URLs**. For local testing also add `http://localhost:8787/app.html`.
5. From **Project Settings → API Keys**, copy the project URL, the publishable (or anon) key and the secret (or service_role) key.

### 2. Groq

Create an API key at https://console.groq.com/keys. Before launch, move to Groq's paid Developer plan so many users at once do not hit free-tier limits.

### 3. Lemon Squeezy

1. Create a store and a product called "1 interview" with the price you choose. Copy its **variant ID**.
2. Optional: a second product "3 interviews" at a price you choose. Copy its variant ID.
3. Create an API key under **Settings → API**.
4. Create a webhook under **Settings → Webhooks**:
   - URL: `https://YOUR-DOMAIN/api/webhooks/lemonsqueezy`
   - Events: `order_created` and `order_refunded`
   - Set a signing secret and copy it.

### 4. Cloudflare

```
npm install
npx wrangler login
```

Edit `wrangler.jsonc` and fill in `SUPABASE_URL`, `SUPABASE_ANON_KEY`, `LS_STORE_ID` and `LS_VARIANT_SINGLE` (and add `"LS_VARIANT_PACK3": "..."` if you made the 3-pack). Then add the secrets. Each command asks you to paste the value:

```
npx wrangler secret put SUPABASE_SERVICE_KEY
npx wrangler secret put GROQ_API_KEY
npx wrangler secret put LS_API_KEY
npx wrangler secret put LS_WEBHOOK_SECRET
```

Optional, to use Claude for answers:

```
npx wrangler secret put ANTHROPIC_API_KEY
```

Then set `"ANSWER_PROVIDER": "anthropic"` in `wrangler.jsonc`. Groq stays as the automatic backup.

Deploy:

```
npm run deploy
```

### 5. Chrome extension

1. In Supabase SQL Editor, run `supabase/002_extension.sql` once.
2. In Chrome open `chrome://extensions`, turn on **Developer mode**, click **Load unpacked** and pick the `extension` folder.
3. Open your site, sign in, and press **Connect extension** on the home screen (or click the CallCue icon and **Sign in**).
4. Join a Google Meet or Teams call in Chrome, click the CallCue icon and press **Start on this call**.

The extension talks only to your CallCue server; it never holds AI or database keys. It signs in with its own token, which can be revoked with **Sign out** in the extension.

Before publishing to the Chrome Web Store:
- Set `SITE_URL` in `extension/config.js` to your live address.
- In `extension/manifest.json`, replace `http://localhost:8787/*` and `https://*.workers.dev/*` (in `host_permissions` and the second `content_scripts` entry) with your live address, for example `https://callcue.yourname.workers.dev/*`.
- Describe it in the store as a call and interview practice assistant.

### 6. Before going live

- Set `"LS_ALLOW_TEST_MODE": "false"` in `wrangler.jsonc` so test payments no longer add interviews.
- Fill in every `[BRACKET]` in `public/privacy.html` and `public/terms.html`, and have them reviewed.
- Do a full test: sign in, use an interview, and, if you enabled payments, buy one in Lemon Squeezy test mode, use it, and refund it.

## Local testing

```
cp .dev.vars.example .dev.vars   # fill in your secret keys
npm run dev                      # opens http://localhost:8787
npm test                         # runs the automated server tests
```

## Security notes

- API keys live only on the server as Cloudflare secrets. The browser never sees them.
- Browsers cannot read or change the database directly. Row-level security is on, and every database function is locked to the server.
- Payment webhooks are checked with an HMAC signature, and each order adds interviews only once.
- Card details are handled entirely by Lemon Squeezy.
- Call audio and transcripts are not stored.
- Pages send a strict Content Security Policy and other security headers.
