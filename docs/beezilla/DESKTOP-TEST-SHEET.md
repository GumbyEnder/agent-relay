# Trying the app on a real computer

What only a person at a real Windows PC or a real Mac can check. Everything a machine can check runs on
GitHub on each push (`.github/workflows/desktop.yml`, `desktop/smoke.mjs`): first start, sign-in on the
computer, modes, Lockdown, what the Hive says there, keys, closing, a crash, the older database, and the
window itself on Linux. Nothing on this sheet publishes anything.

Write next to each line: **OK**, or what you saw instead. With a problem, send `main.log`
(menu **BeeZilla › Open Logs Folder**) and a picture.

**You need:** about an hour, a microphone, a test key from an AI company with a small credit on it, and a
BeeZilla account you can sign in to. Voice and answers use that key or account, so they cost a little.

## A. Get it running without publishing

Once, on both: install Git and Node 22.12 or newer, then in a terminal:

```
git clone -b <the branch to try> <the address of the copy that has it> beezilla-test
cd beezilla-test
npm ci
npm run build
npm install --prefix desktop
```

**First make a copy of the data folder** if BeeZilla is already on this computer, with the app closed:
`%APPDATA%\BeeZilla` on Windows, `~/Library/Application Support/BeeZilla` on a Mac.

### A1. From the source (Windows and Mac)

Close an installed BeeZilla first: only one can be open. Give the test its own folders, so it can't touch
your real work:

- Windows (PowerShell): `$env:BZ_DATA_DIR="$HOME\bz-test\data"; $env:BZ_FILES_DIR="$HOME\bz-test\files"; $env:BZ_LOG_DIR="$HOME\bz-test\logs"`
- Mac: `export BZ_DATA_DIR=~/bz-test/data BZ_FILES_DIR=~/bz-test/files BZ_LOG_DIR=~/bz-test/logs`

Then `npm start --prefix desktop`. The first time it downloads Electron. You should see the BeeZilla window
within about half a minute. Updates are off when it runs this way.

### A2. A real installer (Windows)

```
node desktop/dist.mjs stage
cd desktop
.\node_modules\.bin\electron-builder --win nsis --publish never
```

`dist-desktop\BeeZilla-Setup-0.3.7.exe` appears. (`dist.mjs all` is for releases: it refuses without the
release's publisher keys.) It isn't signed, so Windows warns: **More info › Run anyway**.

### A3. A real app (Mac)

```
node desktop/dist.mjs stage
cd desktop
./node_modules/.bin/electron-builder --mac --publish never
open ../dist-desktop/mac*/BeeZilla.app
```

It is signed for this Mac only. On another Mac, macOS says it can't be opened: that is expected.

**A Mac isn't a release target yet.** Missing: an Apple developer certificate and notarizing, a .dmg, one app
for both Intel and Apple chips, an update feed for the Mac, a 1024-pixel icon, a Mac menu (Cmd+X, Cmd+Z,
Cmd+W and Hide are not in it), and a Mac in the GitHub tests.

### A4. Optional: let it test itself here too

After A2 or A3, from the top folder: `node desktop/smoke.mjs`. It opens windows by itself for about two
minutes and calls no AI. Every line should start with PASS (SKIP is fine for the source graph check).

## B. The first start (Windows and Mac)

| # | Do | You should see |
|---|---|---|
| 1 | Start it on an empty test folder | One BeeZilla window with **Getting started** in it. No error box, no white page, no firewall question |
| 2 | Walk through the steps, back and forth. At **Your AI**, press **Open the app's Settings** and close that window. Pick a mode, then press **Skip for now** | It keeps your place, and only one window asks for an AI at a time. Talk opens, with the yellow **Talk to BeeZilla** button and the box |
| 3 | Ask something before any AI is connected | A plain sentence that no AI is connected yet, and a way to connect one. Settings may open by itself once |
| 4 | Drag the window small and large, and to a second screen with other scaling | Nothing overlaps or gets cut off; letters stay sharp |
| 5 | Press a link to a website, and copy a link with a Copy button | The website opens in your own browser, not in BeeZilla. The copied text pastes elsewhere |

## C. Connect an AI

| # | Do | You should see |
|---|---|---|
| 6 | Menu **BeeZilla › Connect BeeZilla account…**, then **Email link in browser** | Your browser opens. The code there is the same as in the small window. After you approve, your name is in the app |
| 7 | Say hello in Talk | An answer within a few seconds |
| 8 | Leave the app open for 20 minutes, then ask again | An answer, without signing in again |
| 9 | Settings: sign out. Choose **My own key**, paste the test key, Save | "Saved", and the key is never shown whole again |
| 10 | Ask something, then close and open the app and ask again | Both answered with your key |
| 11 | Open `inference.json` in the data folder with Notepad or TextEdit | `"encrypted": true`, and your key is nowhere to be read. On a Mac the Keychain may ask once: allow it |

## D. Voice

| # | Do | You should see |
|---|---|---|
| 12 | Press **Talk to BeeZilla** for the first time | Mac: a question for the microphone with a sentence from BeeZilla; allow it. Windows: no question, but Windows Settings › Privacy › Microphone must allow desktop apps |
| 13 | Say two sentences, pause, say one more, press Send | Your words collect in the box; nothing is sent before Send. The answer comes |
| 14 | Press the wave button (**Live voice**) and just talk | A pause sends it, and BeeZilla answers out loud |
| 15 | Talk over the answer. Then only say "mm-hm" | Talking over it stops it and answers you. "Mm-hm" doesn't |
| 16 | Do 14 on loudspeakers, not headphones | It doesn't answer its own voice |
| 17 | Refuse the microphone in the computer's settings, then press Talk | A sentence that says what to do. Not silence. Allow it again afterwards |
| 18 | Settings › Microphone: **Record 3 s & transcribe**, with a second microphone chosen | The words you said, from the microphone you chose |

## E. Lockdown, with the network watched

Watch: on Windows, Resource Monitor › Network › **TCP Connections**, tick every BeeZilla. On a Mac, in Terminal:
`while true; do lsof -nP -iTCP -sTCP:ESTABLISHED | grep -i -e beezilla -e electron | grep -v 127.0.0.1; echo --; sleep 1; done`

| # | Do | You should see |
|---|---|---|
| 19 | Choose **Lockdown**, wait two minutes without touching anything | No new connections, except the ones named below |
| 20 | Ask three things, one of them "look up today's news" | Only your AI's address. It says it doesn't look things up in Lockdown |
| 21 | Ask for a picture, open the Hive, open the Cloud page and look at Push | Each says that Lockdown is why it's off. No new address |
| 22 | Choose Open | It says why Open isn't there on a computer, and the mode stays |

Known and allowed: `github.com` and its download servers a few seconds after each start (the update check);
with a connected account
`beezilla.net`, for its pass and for what comes down. Outside Lockdown the window also asks
`redirector.gvt1.com`, once, on the second start, for the spelling dictionary (Chromium's own), and the Hive is at the website's address. Anything else is a finding: note the address and the time.

## F. The Hive

It is the real one, on the website: whatever you say yes to there goes to strangers, without your name.

| # | Do | You should see |
|---|---|---|
| 23 | Back in **Advocate**, before linking this computer, open the Hive | "Link this computer to your BeeZilla account first", with a button to the Cloud page. Linked there, the Hive opens |
| 24 | Settings gear, **Privacy and approvals**: choose how much AI use it may spend, then ask in Talk for "a better way to do my invoices" from the Hive | A question with every word that would leave, before anything does. No Honey Drops anywhere: everything there is free or a swap |
| 25 | On **Privacy and approvals**, set one kind to **Always yes** and one to **Never**, close and open the app | They are still set |

## G. A day with it

| # | Do | You should see |
|---|---|---|
| 26 | Let the computer sleep for ten minutes in the middle of a conversation, wake it, ask on | An answer. No error box, no sign-in page |
| 27 | The same with Live voice on | It goes on, or says it stopped. The microphone light goes off when it's off |
| 28 | Turn the network off, ask, turn it on, ask again | A plain sentence, then an answer |
| 29 | Close the window. Look in Task Manager or Activity Monitor after 20 seconds | Windows: no BeeZilla left. Mac: it stays in the Dock until Cmd+Q, then nothing is left |
| 30 | Open it again | Your conversations, mode, key and boards are as you left them |
| 31 | End BeeZilla in Task Manager or Force Quit, then open it | It opens signed in, with everything in it |
| 32 | Start it twice | The window that was open comes to the front |
| 33 | Make a picture or document, right-click it, **Show in folder** | Explorer or Finder opens with it picked |

## H. Over an installed 0.3.7 (Windows)

| # | Do | You should see |
|---|---|---|
| 34 | On a PC with 0.3.7 and real work in it: note three conversations, a drawing, a document, your key. Copy `%APPDATA%\BeeZilla`. Install the file from A2 over it | The same folder is offered, no question about data |
| 35 | Start it | The first start takes longer, once. All of it is there. Getting started doesn't open for someone who has conversations |
| 36 | Ask something | Your account or key still works |
| 37 | Settings › Check for updates | "Up to date" or a newer version. Not an error |
| 38 | Uninstall in Windows Settings › Apps | The app and its shortcuts are gone. `%APPDATA%\BeeZilla` and Documents\BeeZilla are still there: your work isn't deleted |
| 39 | Install again | Your work is back |

To go back to 0.3.7, uninstall, put the copy of the folder back, and install 0.3.7. Don't let 0.3.7 open a
folder the newer app has used: nobody has tried that.

## Clean up

Delete `bz-test` and `beezilla-test`, and take the test key back at the AI company.
