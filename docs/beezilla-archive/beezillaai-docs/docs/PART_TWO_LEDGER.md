# Website journey — Part Two

## Continuous revision — 2026-09-07

This revision supersedes the old separate-page, archive and labeled reveal contracts below. The authoritative live handoff remains the Poly `WebsiteJourney.md`.

- C01 Implemented: Part Two appended after V2 expressions, with root now defaulting to V2. Legacy Part Two routes redirect to the corresponding in-page version.
- C02 Verified locally: one audio node, continuous playback position through the chapter and every website tab; manual mute survives.
- C03 Verified locally: separate website tabs below main controls, selected composite plus original 1–7. Keyboard navigation, URL selection and narrow-screen fit tested.
- C04 Implemented: V5 opening, V4 scale wall, V5 shutter reveals; third attempt uses V4's page-you-could-follow copy and steps collage.
- C05 Verified locally: yellow centered landing text opens a regular hexagon directly into hero pixels. Full image strip stays pinned, then releases continuously.
- C06 Verified locally: archive/dialog, enlargement controls, 03 placeholder, image captions and closing narrative removed; historical source files preserved.
- C07 Verified: approved orchestration and board PNGs copied byte-for-byte from `Completed Final`; hero unchanged pending user's next selection. Board image retained; “final fold unnecessary” interpreted as the redundant closing narrative, consistent with the request to use the new approved board.
- C08 Local verification: 99 browser checks passed across desktop/phone/small-phone reduced motion, no runtime errors; six soundtrack unit tests, lint and types passed. First test caught and corrected sticky reveal geometry. Final build/publication checks recorded in Poly after completion.
- C09 Pending at source snapshot: exact source push, production publication/live QA, two new image backups and Poly reconciliation.

Approved image SHA-256:

- `fold-02-final.png`: `1dc01376eb6f67a963be140773b4f837510edd51e17973c8a2c96c51d60598ac`
- `fold-03-final.png`: `58b45a79f8105cc68e93c114374193b9db891f42e9adddb663a6987af1140590`

## Historical Part Two baseline

Scope captured 2026-09-07. Preserve Part One and the historical options. The new deliverable is a presentation of website exploration, not an implemented product website. The requested 1,500-image headline describes the wider image journey; the on-page archive is a curated subset of actual website explorations, not 1,500 fabricated failures.

| ID  | Requirement                                                        | Actual state                                                                                                                        |
| --- | ------------------------------------------------------------------ | ----------------------------------------------------------------------------------------------------------------------------------- |
| P01 | Preserve V1, V2 and original 1–7 / A–C                             | Runtime verified; only V2 continuation link appended                                                                                |
| P02 | Original full contact sheets, bad layouts, authentic broad archive | Reviewed: 9 full collages, 2 early layouts, 389 individual website studies; 8 Part One references excluded                          |
| P03 | Prominent 1,500 images and human many-to-one narrative             | Reviewed and runtime verified                                                                                                       |
| P04 | Seven genuinely different narrative/layout/motion versions         | All 7 implemented, visually reviewed and runtime verified                                                                           |
| P05 | Three-image website reveal, no premature final spoilers            | All 3 verified below the narrative, natural aspect ratios retained                                                                  |
| P06 | Retain selected lower fold; two other folds easily replaceable     | LF-01R retained; OC-01 and SF-04 explicitly labeled current previews                                                                |
| P07 | Full-sheet viewing, archive list, keyboard/mobile/reduced motion   | Verified; keyboard focus corrected after enlarging thumbnails                                                                       |
| P08 | Runtime, visual and production build verification                  | 550 full-suite checks passed; 86 targeted refinement checks passed; lint, typecheck and build passed                                |
| P09 | Push repo, deploy same private site, verify served bytes           | Publication pending at source snapshot; final state recorded in the authoritative Poly WebsiteJourney.md                            |
| P10 | Public-facing assets and reconciled status saved to Poly           | 414 assets uploaded/retrieved/checksum matched; refreshed overview verification and final reconciliation pending at source snapshot |

## Proof contract

Before scaling asset preparation: prepare one complete contact sheet as WebP, preserve its aspect ratio and source dimensions, inspect it at full size, verify checksum and useful resolution. Durable output: `public/brand/website-journey/boards/`. Then derive archive thumbnails only from verified local source files, with one owner and sequential bounded work. No image generation, no new paid batch. Up to two pilot conversions if the first fails. Public Poly custody mirrors runtime assets, not private prompts or raw internal source records.

## Source choices

- Selected lower fold: `Lower Fold Refinement 2026-09-07/LF-01R-refined-workboard.png` (source README explicitly selected).
- Current hero preview: `Hero Oxanium Character Refinements 2026-09-07/OC-01-original-character.png`.
- Current second-fold preview: `Second Fold Refinements 2026-09-07/sf-04-compact-listening-portrait-refined.png` (source README recommends this phone-free direction).
- These choices are snapshotted for this presentation; concurrent image-generation work is not modified.

## Verification

Local evidence: `outputs/website-journey/qa/results.json` (550/550), `refined-qa/results.json` (86/86), screenshots for all seven desktop and phone presentations, each final fold and full-sheet viewer. The full run preceded removal of eight off-topic archive references; the final live checks use the curated 389-study set. Source receipt hashes are in `source-receipts.json`. Poly backup receipts are in `poly-backup/receipts.json`.

Visual review corrected empty space in the moving wall, keyboard focus after modal thumbnail removal, filmstrip holding time, low contrast during scale/reel transitions, and moving papers overlapping mobile copy. Final presentation artwork has not been stretched or regenerated.

The live completion ledger is `//Home/Projects/BeeZillaAI/WebsiteJourney.md`; this source ledger is the pre-publication snapshot. The final deployment receipt and served-source checks are kept under local `outputs/website-journey/` so secrets and private infrastructure details never enter Poly.
