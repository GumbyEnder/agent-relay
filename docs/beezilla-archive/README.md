# BeeZilla archive

BeeZilla material that lived only on the owner's Mac, copied here on 1 December 2026 so it is kept with the code. Nothing in this folder is used by the app: it is a record of earlier design and planning work, mostly the September 2026 website and brand work, and the progress reports of November 2026.

The owner asked for it on 30 November 2026: "Take all of the Beezilla stuff and post it to the agent relay repo that you can find on this computer."

In all: 725 archived files (109 MB with this README and `MANIFEST.tsv`). Everything was copied; nothing on the Mac was moved or deleted.

## What is here

| Folder | What it is | Came from | Files |
|---|---|---|---|
| [`reports/`](reports/) | Progress and design report pages Claude made for the owner, 9 November to 1 December 2026, with screenshots of BeeZilla running on the owner's Mac. Download one and open it in a browser. | ~/Desktop/Claude Pages | 32 |
| [`design-2026-09/completed-final/`](design-2026-09/completed-final/) | The two website fold pictures the owner approved as final on 7 September 2026, with their notes. Their exact, unchanged originals are already in the app as `public/brand/beezilla/journey/website-journey_folds_fold-02-final.png` and `…fold-03-final.png`. | ~/Documents/ChatGPT/BeeZilla/Completed Final | 9 |
| [`design-2026-09/chosen-2.0/`](design-2026-09/chosen-2.0/) | The 30-picture decision gallery (`Decision-Gallery.md`) and the picks for each part of the page. | ~/Documents/ChatGPT/BeeZilla/Chosen 2.0 | 62 |
| [`design-2026-09/chosen-3.0/`](design-2026-09/chosen-3.0/) | The 60-picture decision gallery of round 3 (`Decision-Gallery.md`), its rules, and the refinement picks. | ~/Documents/ChatGPT/BeeZilla/Chosen 3.0 | 65 |
| [`design-2026-09/chosen-4.0/`](design-2026-09/chosen-4.0/) | The 130 pictures accepted in the 200-picture correction batch, and its brief (`README.md`). | ~/Documents/ChatGPT/BeeZilla/Chosen 4.0 | 131 |
| [`design-2026-09/board-gaze-and-chrome-2026-09-10/`](design-2026-09/board-gaze-and-chrome-2026-09-10/) | The last board study (10 September). | ~/Documents/ChatGPT/BeeZilla | 9 |
| [`design-2026-09/website-assets/`](design-2026-09/website-assets/) | The website asset set. | ~/Documents/ChatGPT/BeeZilla/website-assets | 4 |
| [`design-2026-09/chosen-picks/`](design-2026-09/chosen-picks/) | Pictures the owner picked (the "Chosen" folder). | ~/Downloads/Chosen | 31 |
| [`design-2026-09/fold-1-latest/`](design-2026-09/fold-1-latest/) | The newest first-fold (top of the page) pictures. | ~/Downloads, the "Fold 1" folders | 49 |
| [`design-2026-09/original-inspiration/`](design-2026-09/original-inspiration/) | The original BeeZilla design pictures the September work started from. | ~/Downloads/BeeZilla-Original-Inspiration | 38 |
| [`design-2026-09/website-concepts-sep-3/`](design-2026-09/website-concepts-sep-3/) | Website concepts made in Codex on 3 September (the "BeeWeb images" chat). | ~/Downloads, "Codex Image Sep 3" pictures | 26 |
| [`design-2026-09/website-concepts-downloads/`](design-2026-09/website-concepts-downloads/) | Two more website concepts found loose in Downloads. | ~/Downloads | 2 |
| [`pitch-2026-09/`](pitch-2026-09/) | The website reveal ("Update Biz website reveal" chats, 27 September to 2 October): the notes for every revision and the selection gallery. | ~/Documents/Codex/2026-09-27/beezilla-pitch-2-everyone-can-now/outputs | 86 |
| [`art/zillas/`](art/zillas/) | Zilla agent art: the starter Zillas and Code Monkey. | ~/Documents/BeeZilla art | 2 |
| [`art/expressions/`](art/expressions/) | BeeZilla's faces: the expression sheet, and 25 circle-safe expressions plus a blank head. | ~/Documents/Codex/2026-09-02 and ~/Downloads | 26 |
| [`art/social/`](art/social/) | The social sharing picture ("One voice. The whole hive."). | ~/Documents/Codex/2026-09-02 | 1 |
| [`website-2026-09/`](website-2026-09/) | Source code of the BeeZilla website export of 29 September (story pages, presentation, reactions). Its pictures and sounds are not included; see "Left out". | ~/Downloads/BeeZilla-website | 134 |
| [`beezillaai-docs/`](beezillaai-docs/) | The README and docs of the BeeZillaAI website repository: the journey, progress, feedback and build ledger. | BeeZillaAI repository (the owner's other GitHub account, private) | 18 |
| [`MANIFEST.tsv`](MANIFEST.tsv) | Every archived file: where it came from, its original size and SHA-256, and how it was stored. | | |

## How pictures are stored

Pictures up to 400 KB are copied unchanged. Larger ones are stored as smaller WebP copies (longest side at most 2048 pixels, quality 86) so the repository stays light: 378 pictures are stored this way. The full-size originals stay on the owner's Mac, and `MANIFEST.tsv` gives each original's size and SHA-256 so it can always be matched. 91 files were exact copies of something already archived; they are listed in `MANIFEST.tsv` and stored once.

## Private details removed

- Folder paths on the owner's Mac are shortened to `~`, and temporary-folder paths are removed.
- The owner's computer name is blacked out in three places in the screenshots of `reports/BeeZilla-cloud-and-computer.html`.
- The owner's other GitHub account name is replaced by `OWNER-ACCOUNT`.
- Every text file was scanned for email addresses, keys, tokens and passwords, and the text in all 165 report screenshots was read with on-device text recognition (which can miss very small text) and the pictures were looked over: the only addresses found are made-up test accounts (`…@test.local`), and no keys or passwords were found.
- The owner's own messages to AIs (chat text, the original written brief) are not here.
- The website export's `.gitignore` is stored as `gitignore.txt`, so it does not act on this repository.
- Picture prompts, critiques and progress notes stayed on the Mac, following the rule the September work set for itself: "Prompts, critiques, rejected attempts, temporary cache files, private notes, and local paths remain local."

## Left out (still on the owner's Mac)

These stay on the Mac because they are too big for a code repository, are copies of each other, or are private. Together they are about 24.9 GB, much of it the same pictures several times over.

| What | Where on the Mac | Files | Size | Why |
|---|---|---|---|---|
| Every BeeZilla picture collected on 7 Sep 2026 | `~/Downloads/BeeZilla - Every Image - 2026-09-07` | 1671 | 1.5 GB | Bulk set: hundreds of generated pictures and in-between versions. Too big for the code repo; the chosen and final pictures from these rounds are in the archive. |
| The latest 300 pictures as of 5 Sep 2026 | `~/Downloads/BeeZilla - Latest 300 Images - 2026-09-05` | 300 | 475 MB | Bulk set: hundreds of generated pictures and in-between versions. Too big for the code repo; the chosen and final pictures from these rounds are in the archive. |
| All BeeZilla project pictures (website renders, drafts, studies) | `~/Downloads/BeeZilla Images` | 857 | 571 MB | Bulk set: hundreds of generated pictures and in-between versions. Too big for the code repo; the chosen and final pictures from these rounds are in the archive. |
| Preview copies of every picture | `~/Documents/ChatGPT/BeeZilla/.preview-all-images` | 856 | 571 MB | Copies of the bulk set above. |
| Preview copies of the latest 300 | `~/Documents/ChatGPT/BeeZilla/.preview-latest-300` | 300 | 475 MB | Copies of the bulk set above. |
| Older preview copies | `~/Documents/ChatGPT/BeeZilla/previous-previews` | 1 | 507 MB | Copies of the bulk set above. |
| Chosen 2.0: generated | `~/Documents/ChatGPT/BeeZilla/Chosen 2.0/generated` | 61 | 108 MB | Every generated attempt; the accepted ones from the gallery are in the archive. |
| Chosen 3.0: generated | `~/Documents/ChatGPT/BeeZilla/Chosen 3.0/generated` | 121 | 228 MB | Every generated attempt; the accepted ones from the gallery are in the archive. |
| Chosen 2.0: rejected | `~/Documents/ChatGPT/BeeZilla/Chosen 2.0/rejected` | 32 | 60 MB | Rejected attempts. |
| Chosen 3.0: rejected | `~/Documents/ChatGPT/BeeZilla/Chosen 3.0/rejected` | 22 | 42 MB | Rejected attempts. |
| Chosen 4.0: rejected | `~/Documents/ChatGPT/BeeZilla/Chosen 4.0/rejected` | 34 | 58 MB | Rejected attempts. |
| Chosen 2.0: prompts | `~/Documents/ChatGPT/BeeZilla/Chosen 2.0/prompts` | 5 | 41 KB | Picture prompts and critiques were kept local by the original rule for this work ("Prompts, critiques, rejected attempts, temporary cache files, private notes, and local paths remain local"). |
| Chosen 3.0: prompts | `~/Documents/ChatGPT/BeeZilla/Chosen 3.0/prompts` | 5 | 40 KB | Picture prompts and critiques were kept local by the original rule for this work ("Prompts, critiques, rejected attempts, temporary cache files, private notes, and local paths remain local"). |
| Chosen 4.0: prompts | `~/Documents/ChatGPT/BeeZilla/Chosen 4.0/prompts` | 5 | 32 KB | Picture prompts and critiques were kept local by the original rule for this work ("Prompts, critiques, rejected attempts, temporary cache files, private notes, and local paths remain local"). |
| Chosen 3.0: references | `~/Documents/ChatGPT/BeeZilla/Chosen 3.0/references` | — | — | Reference inputs used while generating. |
| Chosen 4.0: references | `~/Documents/ChatGPT/BeeZilla/Chosen 4.0/references` | 15 | 10 MB | Reference inputs used while generating. |
| Chosen 4.0: tmp-test | `~/Documents/ChatGPT/BeeZilla/Chosen 4.0/tmp-test` | 2 | 842 KB | Temporary test files. |
| Chosen 4.0: all first-fold files (accepted ones are in the archive) | `~/Documents/ChatGPT/BeeZilla/Chosen 4.0/01-first-fold` | 360 | 205 MB | Includes raw sources and versions that were not accepted. |
| Design round: Board Character Fixes 2026-09-07 | `~/Documents/ChatGPT/BeeZilla/Board Character Fixes 2026-09-07` | 6 | 7 MB | In-between design rounds before the finals; the finals and chosen sets are in the archive. |
| Design round: Board Original Proportions 2026-09-07 | `~/Documents/ChatGPT/BeeZilla/Board Original Proportions 2026-09-07` | 8 | 10 MB | In-between design rounds before the finals; the finals and chosen sets are in the archive. |
| Design round: Board Task Gaze 2026-09-07 | `~/Documents/ChatGPT/BeeZilla/Board Task Gaze 2026-09-07` | 4 | 5 MB | In-between design rounds before the finals; the finals and chosen sets are in the archive. |
| Design round: ChatGPT Fold Images 2026-09-07 | `~/Documents/ChatGPT/BeeZilla/ChatGPT Fold Images 2026-09-07` | 20 | 27 MB | In-between design rounds before the finals; the finals and chosen sets are in the archive. |
| Design round: Hero Oxanium Character Refinements 2026-09-07 | `~/Documents/ChatGPT/BeeZilla/Hero Oxanium Character Refinements 2026-09-07` | 11 | 13 MB | In-between design rounds before the finals; the finals and chosen sets are in the archive. |
| Design round: Hero Refinements 2026-09-07 | `~/Documents/ChatGPT/BeeZilla/Hero Refinements 2026-09-07` | 7 | 13 MB | In-between design rounds before the finals; the finals and chosen sets are in the archive. |
| Design round: Hero Refinements R2 2026-09-07 | `~/Documents/ChatGPT/BeeZilla/Hero Refinements R2 2026-09-07` | 9 | 14 MB | In-between design rounds before the finals; the finals and chosen sets are in the archive. |
| Design round: Hero Split Refinements 2026-09-07 | `~/Documents/ChatGPT/BeeZilla/Hero Split Refinements 2026-09-07` | 5 | 7 MB | In-between design rounds before the finals; the finals and chosen sets are in the archive. |
| Design round: Lower Fold Refinement 2026-09-07 | `~/Documents/ChatGPT/BeeZilla/Lower Fold Refinement 2026-09-07` | 4 | 3 MB | In-between design rounds before the finals; the finals and chosen sets are in the archive. |
| Design round: Second Fold Refinements 2026-09-07 | `~/Documents/ChatGPT/BeeZilla/Second Fold Refinements 2026-09-07` | 9 | 11 MB | In-between design rounds before the finals; the finals and chosen sets are in the archive. |
| Design round: board-character-fixes-2026-09-07-work | `~/Documents/ChatGPT/BeeZilla/board-character-fixes-2026-09-07-work` | 74 | 11 MB | In-between design rounds before the finals; the finals and chosen sets are in the archive. |
| Design round: board-gaze-chrome-2026-09-10-work | `~/Documents/ChatGPT/BeeZilla/board-gaze-chrome-2026-09-10-work` | 24 | 2 MB | In-between design rounds before the finals; the finals and chosen sets are in the archive. |
| Design round: focused-parts-v1 | `~/Documents/ChatGPT/BeeZilla/focused-parts-v1` | 31 | 11 MB | In-between design rounds before the finals; the finals and chosen sets are in the archive. |
| Design round: fold-images-2026-09-07-work | `~/Documents/ChatGPT/BeeZilla/fold-images-2026-09-07-work` | 48 | 4 MB | In-between design rounds before the finals; the finals and chosen sets are in the archive. |
| Design round: fold-studies-16x9-v1 | `~/Documents/ChatGPT/BeeZilla/fold-studies-16x9-v1` | 132 | 65 MB | In-between design rounds before the finals; the finals and chosen sets are in the archive. |
| Design round: hero-oxanium-character-refinements-2026-09-07-work | `~/Documents/ChatGPT/BeeZilla/hero-oxanium-character-refinements-2026-09-07-work` | 63 | 30 MB | In-between design rounds before the finals; the finals and chosen sets are in the archive. |
| Design round: hero-refinements-2026-09-07-work | `~/Documents/ChatGPT/BeeZilla/hero-refinements-2026-09-07-work` | 20 | 2 MB | In-between design rounds before the finals; the finals and chosen sets are in the archive. |
| Design round: hero-refinements-r2-2026-09-07-work | `~/Documents/ChatGPT/BeeZilla/hero-refinements-r2-2026-09-07-work` | 20 | 392 KB | In-between design rounds before the finals; the finals and chosen sets are in the archive. |
| Design round: hero-split-refinements-2026-09-07-work | `~/Documents/ChatGPT/BeeZilla/hero-split-refinements-2026-09-07-work` | 43 | 4 MB | In-between design rounds before the finals; the finals and chosen sets are in the archive. |
| Design round: lower-fold-refinement-2026-09-07-work | `~/Documents/ChatGPT/BeeZilla/lower-fold-refinement-2026-09-07-work` | 15 | 3 MB | In-between design rounds before the finals; the finals and chosen sets are in the archive. |
| Design round: poly-record-backups-2026-09-04 | `~/Documents/ChatGPT/BeeZilla/poly-record-backups-2026-09-04` | 1 | 2 KB | In-between design rounds before the finals; the finals and chosen sets are in the archive. |
| Design round: preview-compatible-images | `~/Documents/ChatGPT/BeeZilla/preview-compatible-images` | 4 | 169 KB | In-between design rounds before the finals; the finals and chosen sets are in the archive. |
| Design round: round-3 | `~/Documents/ChatGPT/BeeZilla/round-3` | 245 | 85 MB | In-between design rounds before the finals; the finals and chosen sets are in the archive. |
| Design round: second-fold-refinements-2026-09-07-work | `~/Documents/ChatGPT/BeeZilla/second-fold-refinements-2026-09-07-work` | 29 | 7 MB | In-between design rounds before the finals; the finals and chosen sets are in the archive. |
| Chosen 4.0 progress notes | `~/Documents/ChatGPT/BeeZilla/Chosen 4.0/Progress.md` | 1 | 15 KB | Working notes. |
| Collection scripts and manifests (*.py, *-manifest.json, *.csv) | `~/Documents/ChatGPT/BeeZilla` | — | — | Bookkeeping files full of this Mac's folder paths; MANIFEST.tsv in the archive records where every archived file came from instead. |
| Photoshop source of the faces | `~/Downloads/Chosen/faces.psd` | 1 | 11 MB | Photoshop file; the faces themselves are in the archive as pictures. |
| Website export (zip) | `~/Downloads/BeeZilla-website-and-continuity.zip` | 1 | 264 MB | Same content as the BeeZilla-website folder. |
| Website export (zip, second copy) | `~/Downloads/BeeZilla-website-and-continuity (1).zip` | 1 | 264 MB | Duplicate download. |
| Website export (zip, third copy) | `~/Downloads/BeeZilla-website-and-continuity (2).zip` | 1 | 264 MB | Duplicate download. |
| Expressions zip, second copy | `~/Downloads/BeeZilla-Blank-and-25-Circle-Safe-Expressions (1).zip` | 1 | 6 MB | Duplicate download; the pictures are in art/expressions/circle-safe. |
| Website export pictures, sounds and fonts (732 files) | `~/Downloads/BeeZilla-website/public` | 732 | 260 MB | Website media is too big for the code repo; the website code is in website-2026-09/. |
| Round 2 concepts folder | `~/Downloads/BeeZilla-25-Website-Concepts-Round-2` | 1 | 6 KB | Empty. |
| Black mask shape ("New Project") | `~/Downloads/New Project.png` | 1 | 13 KB | A plain mask, not artwork. |
| Website reveal revisions (pitch work, late Sep) | `~/Documents/Codex/2026-09-27/beezilla-pitch-2-everyone-can-now/outputs` | 343 | 3.6 GB | Revision rounds 2 to 14 are too big for the code repo (revision 11 alone is 2.9 GB); the selection gallery and all notes are in the archive. |
| Website reveal working copies | `~/Documents/Codex/2026-09-27/beezilla-pitch-2-everyone-can-now/work` | 23481 | 12.9 GB | Working copies of the BeeZillaAI website code. |
| BeeZillaAI brand folder (identity, inspiration, generated art, archives) | `~/Documents/Codex/GitHub/OWNER-ACCOUNT/BeeZillaAI/brand` | 235 | 469 MB | Committed parts are kept in the private BeeZillaAI repository on the owner's other GitHub account; large originals stay on this Mac. |
| BeeZillaAI website media | `~/Documents/Codex/GitHub/OWNER-ACCOUNT/BeeZillaAI/public` | 531 | 66 MB | Kept in the private BeeZillaAI repository on the owner's other GitHub account. |
| BeeZillaAI generated outputs | `~/Documents/Codex/GitHub/OWNER-ACCOUNT/BeeZillaAI/outputs` | 1133 | 633 MB | Generated renders and checks; too big for the code repo. |
| Pictures Codex generated inside the BeeZilla chats (697 pictures) | `~/.codex/generated_images` | 697 | 1.1 GB | Same pictures as the bulk sets above, stored by chat. |
| The Codex chats about BeeZilla themselves | `~/.codex/sessions` | — | — | Private conversations: kept in a private folder on this Mac, not in this public repo. |
| Codex review workspaces (Nov 17 to 25) | `~/Documents/Codex/2026-11-17` | — | — | Copies of this repo's own code used for reviews; the code itself is already in this repo. |
| Picture prompts and critique notes found next to the archived work (22 files) | `~/Documents` | 22 | 1 MB | Kept local, following the rule the September work set for itself: "Prompts, critiques, rejected attempts, temporary cache files, private notes, and local paths remain local." |
| The owner's original written brief for the website | `~/Documents/Codex/GitHub/OWNER-ACCOUNT/BeeZillaAI/docs/source/BeeZillaAI.md` | 1 | 113 KB | The owner's own message to an AI; kept private. |

## Also kept elsewhere

- The Codex chats about BeeZilla (10 conversations with the owner, plus their helper tasks) are saved in a private folder on the owner's Mac. They are private conversations, so they are not in this public repository.
- The BeeZillaAI website repository (on the owner's other GitHub account, private) keeps the committed website code and brand files.
- Some of the September pictures were also uploaded to the owner's Poly storage (BeeZillaAI project).

## For developers

This folder is not part of the app. It is left out of the Docker build (`.dockerignore`) and out of ESLint (`eslint.config.mjs`), so the archived website code is never built or linted as app code.
