<div align="center">

# 🎙️ CallCue

**A free and open-source live interview and call assistant.**
It listens to your Google Meet or Microsoft Teams call in Chrome and shows short talking points, based on your CV, in a transparent overlay.

[![License: MIT](https://img.shields.io/badge/License-MIT-green.svg)](LICENSE)
[![PRs Welcome](https://img.shields.io/badge/PRs-welcome-brightgreen.svg)](#-contributing)
[![Built on Cloudflare Workers](https://img.shields.io/badge/Cloudflare-Workers-orange.svg)](https://workers.cloudflare.com)

Made by **[Sandeep Kumar Naysrania](https://github.com/Naysrania18)**

⭐ **If CallCue helps you, please star the repo. It helps other people find it.** ⭐

</div>

---

<p align="center">
  <img src="docs/screenshot-home.png" alt="CallCue landing page with the live talking-points overlay" width="800">
</p>

## ✨ What it does

1. You sign in and add your CV.
2. You join a Google Meet or Teams call in Chrome (or use the desktop app).
3. CallCue turns the call audio into text and writes short, relevant talking points from your CV.
4. The points appear in a draggable overlay on top of the call.

## 🧱 Tech stack

- **Website and server:** Cloudflare Workers (one project serves both)
- **Sign-in and database:** Supabase (Google sign-in)
- **Speech to text:** Groq Whisper
- **Answers:** Groq GPT-OSS by default, or Claude, with automatic fallback between them
- **Payments (optional, off by default for your own copy):** Lemon Squeezy, only if you decide to charge for your own deployment
- **Chrome extension:** transparent, draggable overlay on Google Meet or Teams
- **Desktop app:** Electron (Windows and Mac)

## 📥 Download

**Just want to use the app?** Get the installer (no coding needed):

| Platform | Download |
|---|---|
| 🪟 Windows | [CallCue-Setup-0.1.3.exe](https://github.com/Naysrania18/callcue-releases/releases/download/v0.1.3/CallCue-Setup-0.1.3.exe) |
| 🍎 Mac | [CallCue-0.1.3-mac.dmg](https://github.com/Naysrania18/callcue-releases/releases/download/v0.1.3/CallCue-0.1.3-mac.dmg) |

All versions: [Releases page](https://github.com/Naysrania18/callcue-releases/releases).

**🍎 Installing on a Mac**

1. Download the `.dmg` (it works on both Intel and Apple Silicon Macs), open it, and drag **CallCue** into **Applications**.
2. The app is not signed with a paid Apple developer certificate, so macOS may say it "cannot be opened". This is normal for free open-source apps. To open it anyway: in **Applications**, **right-click CallCue → Open → Open**. If that does not work, go to **System Settings → Privacy & Security**, scroll down and click **Open Anyway**.
3. If macOS asks for permission to record the screen or system audio, allow it in **System Settings → Privacy & Security**. CallCue only uses it to hear the call, and never records video.
4. Sign in, join your Google Meet or Teams call, and start.

No installer needed? The **Chrome extension** also works on Mac. See [Chrome extension](#5-chrome-extension).


**Want the source code?**

- **ZIP:** click the green **Code** button at the top of this page, then **Download ZIP**.
- **git:** `git clone https://github.com/Naysrania18/callcue.git`
- **Fork:** click **Fork** at the top right to get your own copy.

## 🚀 Quick start (run it on your own computer)

You need [Node.js](https://nodejs.org) 20 or newer, plus free accounts at Supabase and Groq.

```bash
git clone https://github.com/Naysrania18/callcue.git
cd callcue
npm install
cp .dev.vars.example .dev.vars   # then open .dev.vars and paste YOUR OWN keys
npm run dev                      # opens http://localhost:8787
npm test                         # runs the automated tests
```

> 🔑 **This repo contains no API keys.** You bring your own. `.dev.vars` is git-ignored, so your keys never get committed. Never paste a key into any file that is not git-ignored.

For the full guide (database, sign-in, payments, deploying to the internet, Chrome extension), see **[Full setup](#-full-setup)** below.

## 🍴 Fork it and make it yours

This project is MIT licensed, so you can use it, change it, sell it or learn from it. Some ideas:

- Add more languages or more call platforms (Zoom, Webex)
- Add other AI providers (OpenAI, Gemini, local models)
- Improve the overlay design or add a dark and light theme
- Make a mobile version, or write better prompts
- Translate the website

To fork: press **Fork** at the top right of this page, then follow the Quick start with your own copy. Before deploying your fork, search for `YOUR-` in `wrangler.jsonc` and fill in your own values, and set `SITE_URL` in `extension/config.js` and `desktop/config.json` to your own address.

## 🤝 Contributing

Contributions of any size are welcome, from fixing a typo to adding a feature.

1. Fork the repo and create a branch: `git checkout -b my-feature`
2. Make your change and run `npm test`
3. Commit and push, then open a Pull Request that explains what you changed and why

Found a bug or have an idea? [Open an issue](https://github.com/Naysrania18/callcue/issues). If you find a **security problem**, please do not post it publicly. Contact the author through their GitHub profile instead.

## ⚖️ Please use it responsibly

CallCue is for practice, preparation and accessibility. Some interviews, employers and countries have rules about using assistance during a live call, and you may need the other side's consent to process call audio. You are responsible for following those rules.

---

## 📖 Overview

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
- The server checks the session before every transcription and every answer. No valid session means no answer.
- Starting an interview on a second device ends the first one, so one account cannot run on several computers at once.
- If an interview ends without giving any answers, it goes back to the account automatically.
- Each interview is capped at 400 transcriptions and 150 answers to stop abuse.

## 🛠️ Full setup

You need free accounts at Supabase, Groq and Cloudflare, plus Node.js 20 or newer. Lemon Squeezy is only needed if you want to charge for your own deployment.

### 1. Supabase

1. Create a project and choose an EU region (for example Frankfurt).
2. Open **SQL Editor**, paste all of `supabase/schema.sql` and run it.
3. Go to **Authentication → Sign In / Providers → Google** and turn it on. Follow Supabase's guide to create the Google OAuth client.
4. Go to **Authentication → URL Configuration**. Set **Site URL** to your website address and add `https://YOUR-DOMAIN/app.html` to **Redirect URLs**. For local testing also add `http://localhost:8787/app.html`.
5. From **Project Settings → API Keys**, copy the project URL, the publishable (or anon) key and the secret (or service_role) key.

### 2. Groq

Create an API key at https://console.groq.com/keys. Before launch, move to Groq's paid Developer plan so many users at once do not hit free-tier limits.

### 3. Lemon Squeezy (optional)

Skip this step if you do not want to charge anyone.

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

## 📄 License

[MIT](LICENSE) © 2026 [Sandeep Kumar Naysrania](https://github.com/Naysrania18). Free to use, modify and share.

---

<div align="center">

**Built by [Sandeep Kumar Naysrania](https://github.com/Naysrania18). If you like it, ⭐ star it, 🍴 fork it, and share it.**

</div>
