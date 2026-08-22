# Data Daddy

**Find the accounts hiding in your inbox — and reclaim your data footprint.**

## The Problem

Over the years, everyone signs up for dozens of websites — a streaming trial here, a
"create an account to checkout" there, a game, a forum, a survey site. Most of these
accounts are forgotten within weeks, but the data stays behind indefinitely: emails,
passwords, payment details, browsing history, sometimes far more.

Nobody audits this manually because there's no single place to see it. The only real
trail is buried in your inbox — every "Welcome to X!" email is a record of an account
you created and probably forgot about. Digging through hundreds of emails by hand to
reconstruct this list, then hunting down each site's account-deletion page individually,
is exactly the kind of repetitive, multi-website browser task nobody actually does.

## The Solution

**Data Daddy** automates the whole discovery process:

1. **Scans your Gmail inbox** for "Welcome to [Service]" emails using a real, authenticated
   browser session driven by **WebCMD**.
2. **Extracts and deduplicates** every service you've signed up for, pulling company name,
   sender email, subject line, and signup/activity signals directly out of the DOM.
3. **Scores each account** on three axes — account age, last-used activity, and privacy/data-exposure
   risk — and flags high-risk, forgotten accounts for cleanup.
4. **Lets you review and select** accounts to act on, with a "Select All High Risk" shortcut
   for fast triage.
5. **Automates the cleanup step** — for each selected account, WebCMD drives a browser session
   to locate the official account-deletion page (or, for demo services built into the app,
   executes the actual delete flow end-to-end) and reports back what it found.

The result: a problem that used to mean manually reading hundreds of emails and clicking
through dozens of unfamiliar account-settings pages becomes a single "Scan" click followed
by a review-and-approve step.

## How WebCMD Powers This

WebCMD isn't a bolt-on demo here — it's the mechanism that makes both core features possible:

- **Inbox scanning**: The `/api/scan` endpoint spawns a persistent WebCMD browser session
  (`webcmd --profile hackathon-mail session create` / `browser run`) that logs into Gmail,
  searches for welcome emails, and extracts structured account data directly from the live
  page — something that's impossible without a real authenticated browser session, since
  Gmail has no public API for this without OAuth app review.
- **Session reuse**: The app keeps a single WebCMD session alive across requests
  (`getSessionId()`) rather than spinning up a fresh authenticated browser every call —
  exactly the "authenticate once, reuse the session" pattern WebCMD is built around, which
  keeps repeated scans and deletions fast.
- **Deletion automation**: The `/api/delete` endpoint drives a second WebCMD browser script
  per selected account — searching for and opening the account's official settings/deletion
  page (or, for the built-in demo services, executing a full click-through deletion flow) —
  and streams live progress back to the UI as each account is processed.

Without WebCMD, this project would either need Gmail's OAuth-gated API (a heavy integration
on its own) plus a hand-written scraper per target site, or it wouldn't be feasible to build
at all in a reasonable timeframe. WebCMD's browser session + scripting model is what lets
one small Express server drive real, authenticated, multi-step web workflows across two very
different websites (Gmail and arbitrary account-deletion pages) with a consistent interface.

## Features

- 🔍 **One-click inbox scan** — pulls real "Welcome to X" emails from Gmail via WebCMD
- 📊 **Risk scoring** — account age, privacy/data-exposure level, and last-used activity,
  each with a human-readable explanation
- 🎯 **Smart filtering & sorting** — filter by risk tier, sort by score or alphabetically
- ⚡ **Bulk actions** — "Select All High Risk" for fast cleanup of the most exposed accounts
- 🗑️ **Automated deletion search** — WebCMD locates each account's deletion settings (or
  completes the deletion for demo accounts) and reports live progress
- 🧪 **Built-in demo mode** — five local demo services with a working end-to-end deletion
  flow, so the whole pipeline can be demonstrated without touching real third-party accounts
- 💾 **Persistent history** — deleted accounts are remembered and excluded from future scans,
  with a running "reclaimed risk" score

## Tech Stack

- **Backend**: Node.js + Express
- **Automation**: [WebCMD](https://webcmd.dev) (browser sessions + scripted extraction)
- **Frontend**: Vanilla HTML/CSS/JS (no build step, single-page UI)
- **Storage**: Local JSON files (`accounts.json`, `delete_targets.json`, `deleted_accounts.json`)

## Getting Started

### Prerequisites
- Node.js 18+
- [WebCMD](https://webcmd.dev) installed and on your `PATH`
- A Google account to authenticate the WebCMD browser session against (used to scan Gmail)

### Install & Run

```bash
npm install
npm start
```

Then open **http://localhost:3000**.

### First run
1. Click **Scan Inbox**. The first scan will open a WebCMD-driven browser session and, if
   not already signed in, prompt you to complete Google login in that browser window.
2. Once signed in, the scan searches Gmail for welcome emails and populates the dashboard.
3. Review accounts, use the risk filters/sort, and select accounts to clean up.
4. Click **Delete Selected Accounts** to have WebCMD locate (or, for demo accounts, execute)
   each account's deletion flow. Progress streams live in the UI.

### Demo mode
Five demo services (`Demo Streaming`, `Demo Social`, `Demo Shopping`, `Demo Gaming`,
`Demo Cloud`) are always available locally at `/demo/service-{1..5}` with a real, working
delete button — useful for demonstrating the full automated deletion flow without needing
a live Gmail account or touching real third-party sites during a presentation.

## Project Structure

```
├── server.js              # Express server + WebCMD orchestration
├── public/index.html       # Single-page dashboard UI
├── accounts.json           # Last scan results (cache)
├── delete_targets.json     # Accounts queued for deletion
├── deleted_accounts.json   # History of completed deletions
└── package.json
```

## Notes

- No credentials are hardcoded — Gmail authentication happens interactively through the
  WebCMD-driven browser session on first use.
- Deletion for real (non-demo) sites currently locates and opens the relevant settings
  page rather than blindly submitting a deletion form, since every site's confirmation
  flow differs — a deliberate safety choice to avoid irreversible actions without a
  human in the loop.
