# VibeBoard

VibeBoard is a mood-aware workspace for soft tasks and quiet focus. Check in with how you feel, find work that matches your energy, and settle into an original soundscape.

It is also the shared login for this set of tools: FibCatch, ApexOrchestrator, vizu-four, Code-Aura, and Armanent. One account and one subscription cover all of them. Free is the default. Pro is the paid plan. Code-Aura is the first tool connected. The others use the same account once they are pointed here.

![The VibeBoard dashboard with a forest check-in, soft tasks, and an atmosphere player](docs/dashboard.webp)

## Run locally

Use Node.js 22.13 or newer.

```bash
npm ci
npm run dev
```

Open [VibeBoard](http://localhost:3000). The guest workspace starts with sample tasks and saves changes in your browser. To try synced workspaces and shareable status pages, create an account using email and a password. Each account starts with an empty workspace.

```bash
npm run lint
npm run typecheck
npm run build
npm start
```

## What’s included

- **Vibe check** pairs a mood with energy and intensity ratings, a private journal note, and optional dictation. A check-in updates your palette, recommends an atmosphere, and can move energy-matched tasks up the list.
- **Soft tasks** support editing, completion, three energy levels, and drag-and-drop using a pointer or keyboard. Focus mode opens a distraction-free timer and starts the selected atmosphere.
- **Atmospheres** are synthesized in the browser with Web Audio. Play rain, café ambience, soft synth, or a forest soundscape. A focus mix sequences three scenes according to your mood.
- **History** shows your last seven days and up to 120 check-ins. Signed-in workspaces sync through the database. Active and paused timers survive reloads.
- **Public status** lives at `/@username` when shared. Unlisted pages have a `noindex` directive, and private pages return a 404. The public card includes a summary derived from mood and ratings, the optional status message, and the optional running timer indicator. Journal notes and tasks stay in the workspace.

## Configure a hosted instance

Copy [.env.example](.env.example) to `.env.local`. Leave a line commented out to leave that feature off. Never commit `.env.local` or any real key.

| What it is for | Variables |
| --- | --- |
| The public address of this site, the login secret, and the database | `BETTER_AUTH_URL` (your public `https://` address), `BETTER_AUTH_SECRET` (at least 32 characters), `DATABASE_URL` (PostgreSQL) |
| Where local account files are stored, if you are not using PostgreSQL | `VIBEBOARD_DATA_DIR` |
| Email sign-in links | `SMTP_URL`, `EMAIL_FROM` |
| Google sign-in | `GOOGLE_CLIENT_ID`, `GOOGLE_CLIENT_SECRET` |
| GitHub sign-in | `GITHUB_CLIENT_ID`, `GITHUB_CLIENT_SECRET` |
| AI check-in summaries | `AI_API_URL`, `AI_API_KEY`, `AI_MODEL` |
| Recorded-voice fallback | `TRANSCRIPTION_API_URL`, `TRANSCRIPTION_API_KEY`, optional `TRANSCRIPTION_MODEL` |
| Pro subscriptions, Stripe test mode only | `STRIPE_SECRET_KEY` (`sk_test_...` or `rk_test_...`), `STRIPE_WEBHOOK_SECRET`, `STRIPE_MONTHLY_PRICE_ID`, `STRIPE_YEARLY_PRICE_ID` |
| Code-Aura sign-in | `CODEAURA_ORIGIN`, `CODEAURA_SERVICE_SECRET` (at least 32 characters, the same value in both apps) |

Generate the auth secret with `openssl rand -hex 32`. Generate a different value the same way for `CODEAURA_SERVICE_SECRET`. For Google or GitHub sign-in, add `/api/auth/callback/google` or `/api/auth/callback/github` to your public address and register that full URL with the provider.

The app creates its tables the first time someone uses it. A PostgreSQL login needs permission to create tables. On your own computer, accounts can use a SQLite file and a generated auth secret in `.vibeboard/`. Set `VIBEBOARD_DATA_DIR` to a permanent folder if one Node process keeps that file. Use PostgreSQL whenever a host starts a fresh copy and does not keep a disk.

`AI_API_URL` should point to a Chat Completions endpoint. When enabled, signed-in check-ins send the mood, ratings, and note to your chosen provider. VibeBoard falls back to its built-in summary when the provider is unavailable. Native dictation depends on the browser. The optional recorded-voice fallback sends a short audio clip to an audio transcriptions endpoint.

### Stripe, test mode only

This app will not charge a live card. A live secret key (`sk_live_...`) turns billing off, and a live webhook event is rejected.

In the Stripe Dashboard, switch on **Test mode**. Create one monthly price and one yearly price. Turn on the customer portal. Add a webhook endpoint for `https://YOUR-DOMAIN/api/billing/webhook` and select `customer.subscription.created`, `customer.subscription.updated`, and `customer.subscription.deleted`. Copy the test secret key, the webhook signing secret (`whsec_...`), and the two test price ids into the environment.

Pro turns on when Stripe sends one of those events for an active or trialing subscription on one of those prices. The same Pro flag is what Code-Aura asks about. Pro also removes the VibeBoard link from a public status page. Canceling in the portal turns Pro off after the webhook arrives.

### Code-Aura

Set `CODEAURA_ORIGIN` to the Code-Aura site address with no path on the end, such as `https://codeaura.example.com`. On Code-Aura, set `VIBEBOARD_ORIGIN` to this site, set `CODEAURA_SERVICE_SECRET` to the same secret, and set `CODEAURA_SHARED_ACCOUNTS=1`. Until that switch is on, Code-Aura keeps shared login turned off.

Code-Aura sends the person to `/api/codeaura/authorize` and then calls `POST /api/codeaura` with `Authorization: Bearer <CODEAURA_SERVICE_SECRET>`. The actions it uses are `exchange`, `session`, `signOut`, `reserve`, `save`, `list`, `read`, and `delete`. `session` answers with the account id, whether Pro is on, and whether Stripe test billing is configured. Saved reviews require Pro. People upgrade or manage the plan on this site, in Settings.

### Where to host it

VibeBoard runs on Node.js 22. Cloudflare can hold the domain name and the HTTPS certificate. Point that domain at the computer that runs `npm start`, or use a Cloudflare Tunnel to that computer.

This app cannot run inside Cloudflare Workers or Cloudflare Pages. Those hosts do not provide the SQLite file, the PostgreSQL connection this app opens, or the email sending it uses. A small Node server, with the domain managed in Cloudflare, is the setup that works. Use PostgreSQL there, not the local SQLite file.

The project ships under the [MIT License](LICENSE).
