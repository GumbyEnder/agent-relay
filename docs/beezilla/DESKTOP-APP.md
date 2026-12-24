# Inside the app on a computer

The app is the same build as the website, started with `BZ_RUNTIME=local`: one owner (`local_owner`), its own
database on the computer, and no account needed. This page says what each feature does there, what it does on
the website, and why they differ. Every difference hangs on the runtime mode; no file is forked. How the app is
packaged and updated: `desktop/PARITY.md`. What moves between the two: `CLOUD-SYNC.md`.

## Feature by feature

| Feature | In the app | On the website | Why |
|---|---|---|---|
| **The privacy mode** | Its own setting, for this computer. Privacy and approvals, the mode step of getting started and the Cloud page say so, with a link to the website's once the app knows an account there | Its own setting. With a computer linked, the same places say the app has its own; without one, nothing is added | Two databases, two settings. Never synced: changing one must not change what the other sends |
| **Open mode** | Off, with the reason and what to do instead | Works, after a yes | Sharing needs an address others can reach |
| **Sharing** a board by link, with a team or with everyone, page links, document links, looking through shared boards | Each says it works on the website: push it to the cloud, share it there | Works, as far as the mode allows | The same |
| **Lockdown: your work** | Nothing goes up to the cloud. What was made on the website still comes down | The work is already in the account there | Coming down sends nothing of the person's |
| **Lockdown: the AI** | Only the AI that answers: the account or key in the app's Settings window, or a key saved under "Your AI key" | Only the AI that answers | `theirAi.ts`, the same code |
| **Lockdown: voice** | The same account that answers typed words: BeeZilla's on its pass, the person's own on their key. With a key saved under "Your AI key", the website's rule | BeeZilla's speech AI; with an own key, OpenRouter's or off | In the app the main key may be the person's own (`appAi()` in `appMode.ts`), and then BeeZilla's account is not there at all |
| **Lockdown: what the app itself still asks** | Updates (a fixed public address, nothing of the person's in it), what is new in a linked account, and a fresh pass for a connected one. The mode's own words name them | Does not apply | Without the pass the AI could not answer; an app that stops updating is less safe |
| **Counting visits** | Never, in any mode | Not in Lockdown | `pageAnalytics.ts` |
| **Connecting an AI** | The app's own Settings window (BeeZilla menu, or the button in getting started) | "Your AI key", or BeeZilla's AI | The app keeps the account and keys in the computer's own secure storage |
| **Keys saved by the server** (your AI key, the link to the cloud) | Locked with a random secret this install made (`key-seal` in its data folder); on a Linux server with one made from the server's key. One locked by an older version still opens | Locked with the server's secret | `userKeys.ts`; a copied database opens nowhere else |
| **Getting started** | Opens by itself on the first start, once, and never where there is work from an older version. Its AI step opens the app's Settings window: no key is typed on that page | Only where `BZ_SETUP_FIRST_VISIT=1` | `gettingStarted.ts`, [HIVE.md](HIVE.md) |
| **Work between conversations** (the advocate) | Only while the app is open, up to the share the person chose, with the app's own AI. With no AI connected, or a sign-in that ran out, it waits and says why | Up to the share, on the website's server | There is no service in the background |
| **Repeating work** | Runs only while the app is open; work missed by more than a day waits for its next time. BeeZilla and the Scheduled tab say so | Run by the website's timer | The app's own clock, `localSchedule.ts` |
| **The Hive** | A guest at the network's one Hive, once this computer is linked to an account; until then it says so. Nothing goes there in Lockdown. It never serves a Hive | The Hive itself, and its counter | `desktop/PARITY.md`, [HIVE.md](HIVE.md). Honey Drops are off on both unless `BZ_HIVE_HONEY=on` |
| **Agents**, only through BeeZilla; **approvals**; **How it works**; the **bounding box**; **privacy notes**; **sorting** what is private | The same. A privacy note also counts a key in the app's Settings window | The same | None of them needs an account |
| **Deleting a conversation** | Goes from this computer. Stays: its file in the BeeZilla folder, and its copy in the cloud, if there are any. The question lists both | Stays: copies on linked computers, and backups for a while | Each side deletes only what it holds |
| **Show in folder** | Works: everything is also a file in Documents › BeeZilla | Not offered | A website has no folder on the computer |
| **Plans and limits** | None of its own: Settings says plans belong to the account on the website. A connected account is counted there | Free, Starter, Pro | The limits protect BeeZilla's own accounts; here the person's own keys pay. The launcher sets the top plan so that none of them bites |
| **BeeZilla's answers about itself** | Answered for the app (`app` in `answers.json`), and a thing only the website does is given as that | As before | `self-knowledge/index.ts` |

## The window

- Only the app's own pages load in the main window, because it holds the bridge to the keys. Any other web
  address or mail link opens in the browser; nothing else is handed to the computer.
- One thing at a time: someone new sees getting started, and the Settings window opens from its AI step. Whoever leaves
  it without an AI gets Settings when Talk opens, once.
- The log (`main.log`) is made to be sent to support, so the engine's lines that quote a reply are kept without
  the words (`withoutTheirWords` in `desktop/logger.mjs`). It does hold the name and email of a connected account.

## Where it is kept true

| What | Test |
|---|---|
| The server's answers | `scripts/test-sweep-desktop-features.ts` |
| The window, first start and the log | `scripts/test-sweep-desktop-window.mjs`; in a real Electron window `scripts/test-desktop-firstrun.mjs` |
| The pages, in a real browser | `scripts/probe-desktop-pages.mjs` |
| The Hive on a computer, and whose AI and limits count | `scripts/test-sweep-this-computer.ts` |
| Getting started, and Privacy and approvals, in the app's window | `scripts/test-sweep-getting-started-page.mjs`, `scripts/test-sweep-privacy-page.mjs` |
