# Security Policy

Thank you for helping keep CallCue and its users safe.

## Reporting a vulnerability

**Please do not open a public issue for security problems.**

Report it privately instead: go to the **Security** tab of this repository and click **Report a vulnerability** (GitHub private vulnerability reporting).

Please include:
- what the problem is and where it is (file, endpoint or screen),
- the steps to reproduce it,
- what an attacker could do with it.

You will get a reply as soon as possible. Please give a reasonable amount of time to fix the problem before you share it publicly.

## Scope

In scope: the code in this repository (server, website, Chrome extension, desktop app, database rules).

Out of scope: problems in third-party services (Supabase, Cloudflare, Groq, Google), social engineering, and denial-of-service by sending huge amounts of traffic.

## Running your own copy

- Never commit API keys. Keep them in `.dev.vars` (git-ignored) locally and in `npx wrangler secret put NAME` on Cloudflare.
- Set a spending limit in your Groq (or Anthropic) account so abuse cannot cost you more than you expect.
- Keep Supabase row-level security on, and use the secret key only on the server.
