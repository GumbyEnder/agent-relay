# BeeZillaAI

A responsive BeeZilla product website alongside the preserved naming and visual Journey.

## Website journey — Part Two

The presentation uses first-person singular throughout Parts One and Two and the preserved earlier variants. The existing soundtrack attempts audible autoplay at low volume, retries on scroll/wheel and on tap/click/keyboard activation if blocked, and keeps the Sound control synchronized with actual playback. A manual mute is never overridden by scrolling. Browser policy can still require a click or tap. `node --test scripts/test-soundtrack.mjs` verifies the autoplay/fallback/mute lifecycle without making audible sound.

`/` and `/presentation/2` now present one continuous journey: naming, character, expressions, then the website story. One audio element remains mounted throughout. The website-version row sits below the main presentation controls and switches only that chapter, without navigation or restarting music. Legacy `/journey/website` and numbered routes redirect into this same presentation.

“Selected” is the default composite: V5 opening, V4's expanding 1,500-image wall, and V5's carbon-shutter openings. Attempt 03 uses V4's “I needed a page you could follow.” and “The message kept getting lost in the layout.” The seven prior treatments remain selectable: wall, filmstrip, annotated proofs, scale, shutters, cutting room and shortlist. Motion uses ordinary vertical scrolling, with static reduced-motion alternatives. The 1,500-image headline refers to the wider journey, not the number of assets on this page. Original complete collages and failed layouts remain in the story, but the archive dialog, invitation and enlargement controls have been removed. Historical image sources are preserved.

“Here’s where I landed.” uses the centered yellow treatment and opens through a regular six-sided hexagon directly into the first website image. There is no 03 placeholder, intervening header, caption, full-size link or closing slide. The image strip pins during the opening and then releases into ordinary scroll, edge-to-edge at natural proportions. These are three images representing the website direction, not an implemented product website.

The first image remains the current OC-01 hero until the user supplies its chosen replacement. The second and third are unchanged approved originals from `Completed Final`: `Orchestration-fold-FINAL.png` and `Board-fold-FINAL--character-refinement-deferred.png`. Their runtime paths are `public/brand/website-journey/folds/fold-02-final.png` and `fold-03-final.png`; the hero remains `fold-01.webp`. Update `components/website-journey/assets.json` when replacing a fold or changing dimensions. Deferred board character refinements are not applied to the approved image.

The 414 historical Part Two WebP assets remain retained in Poly at `//Home/Projects/BeeZillaAI/Images/brand/website-journey/`, with prior upload/retrieval/checksum verification. The two newly selected PNGs are added under its `folds/` folder. `WebsiteJourney.md` in Poly is the current acceptance/deployment/backup record. `node scripts/qa-continuous-journey.mjs` tests the current experience; earlier archive QA describes superseded UI. Private evidence is in `outputs/continuous-journey/`. Scope and design choices are in `docs/PART_TWO_LEDGER.md`.

## BeeZilla product website

The product website is at `/beezilla`: menu, geometric confusion-to-clarity hero, five orchestration bands, interactive task board, profession selector, and silver-laptop subscription footer. The Journey remains at `/` and `/presentation/2`.

`docs/BEEZILLA_WEBSITE_INSTRUCTIONS.md` consolidates the original product brief, every user prompt in the image-study conversation, and the latest corrections. Text takes priority only where it contradicts a visual reference. `docs/BEEZILLA_WEBSITE_PROGRESS.md` records actual verification and publication state.

The one voice CTA opens an explicitly labeled local interactive preview; it does not pretend to connect to a voice/agent backend. Pricing preserves the proposed one-time setup model without inventing a price or checkout. The website has no payment processing, microphone capture, account connection, or autonomous agent service.

Source branch: `codex/beezilla-website`, in the same private Journey repository. Private live preview target: https://the-journey-seven.asdklasdlj.chatgpt.site/beezilla. Consult the current website progress record for verified deployment state.

## Historical Journey delivery records

The following records describe earlier delivery boundaries; the product-website release above supersedes the historical no-deployment restriction for this newly authorized preview.

## Current work — Revision 5

- `/` and `/presentation/1`: the final composite using tightly cropped source details.
- `/presentation/2`: the refined journey — colors, materials, antennae/hands, then gestures/feet/movement/expression, followed by the final character reveal.
- Bottom-right controls preserve direct access to original 1–7, Journey A–C, and V1/V2.
- Opening: Journey B layout, requested headline and yellow line, exact Creed chamfer button with no arrow or glow.
- Naming: V2 streams 2,498 distinct supplied candidates upward through fixed top/bottom fades. “We wanted something anthropomorphic.” is the first beat; “But everything anthropomorphic was taken.” is the second. The search dissolves to black before BeeZilla.net fades into a full yellow endpoint. V1 retains its original 404-name field.
- Visual journey: V1 preserves its five source-detail folds; V2 has four groups/eight individual image boxes. Frames use the actual Creed two-opposite-corner cut without yellow outlines. Quiet gray circuit traces, segmented slashes and registration marks follow the supplied brush references. The upward-pointing color hexagons remain. Carbon-striped blinds fully cover each image until its center reaches 56% of the viewport height; the image fades in as the doors open.
- Final reveal: “Finally, we brought it to life.” fills a centered black frame first. It fades out before the complete supplied character sheet appears in the same pinned frame. There is no duplicate BeeZilla heading. “Relatable, without the uncanny valley.” sits below the unaltered, fully contained sheet. V1 keeps its portrait and separate sheet.
- Ending: “A language of expression.” presents 21 individually extracted transparent PNGs in three enlarged rows, driven only by ordinary vertical scrolling. Movement begins during entry after the first complete cutout clears the bottom edge. All expressions are reachable; reduced motion shows a static 21-image grid.

Generated details do not replace the approved final character. Eleven independent originals are retained and checksummed (the original ten plus the sphere study); exact prompts and inspection findings are in `brand/generated/revision5/`. V2 uses seven generated details and one flat SVG palette. Wings, construction, and the former color/material studies remain archived but are not shown in V2. The original expression sheet remains unchanged. New transparent derivatives retain its opaque pixels exactly; Apple Vision masks were corrected for detached symbols and enclosed white details, with white-matte removal only along partial-alpha edges. No expressions were regenerated.

## Publication boundary

The Revision 5 deliverable is the private GitHub branch `codex/final-journey-composite`. No Revision 5 Sites deployment is authorized in this revision.

The owner-only production Site remains rolled back to Revision 2 / Sites version 4, source `22674c64466061a39f63d326de54a084e96d4b44`:
https://the-journey-seven.asdklasdlj.chatgpt.site

The historical Revision 3 release remains available in Git history and its private release tag; it is not the current production baseline. Original 1–7 and A–C remain accessible in the local review controls.

## Verification and records

- `docs/REVISION5_PRESENTATION_LEDGER.md`: current requirements and evidence-backed status.
- `docs/GENERATED_MEDIA_MANIFEST.md`: original and runtime image provenance.
- `scripts/verify-revision5-assets.mjs`: checks eleven unique originals, hashes, sizes, decode, square geometry, prompt custody, visual acceptance, the supplied sheet's exact bytes, and four flat palette colors.
- `scripts/qa-revision5.mjs`: desktop/phone screenshot and runtime sweep, using external muted Chromium.
- `scripts/qa-revision5-contract.mjs`: exact copy, spoiler timing, navigation, keyboard, touch, geometry, and reduced-motion checks.
- `scripts/qa-revision6-cinematic.mjs`: current V2 dissolve, complete shutter coverage, image fade, Creed cut, brush elements, sequential identity reveal, and all 21 expression visibility checks.
- `docs/EXPRESSION_CUTOUTS.json` and `scripts/verify-expression-cutouts.mjs`: source/crop provenance, hashes, real alpha, clear boundaries, visual acceptance, and exact opaque-pixel preservation.
- `docs/REVISION6_REFERENCES.md`: supplied brush references, actual Creed source, native extraction decisions and corrections.
- `outputs/revision5-qa/` and `outputs/revision5-qa-v2/`: local-only full-fold captures.
- `docs/BUILD_LEDGER.md`: historical release evidence.

The owner authorized the desktop upload connection for the meeting backup. All 99 visitor-facing images, including the 21 transparent cutouts, are stored in [Poly Images](https://poly.app/file/id/GtLc2oOqgdTVZZFzQ5C7Lw), under `//Home/Projects/BeeZillaAI/Images/`, preserving the paths beneath `public/`. Fresh cloud listings and retrieval of every file verified exact byte sizes and SHA-256 matches on 2026-09-04 UTC. `docs/POLY_IMAGE_BACKUP.json` retains the private verification receipt. The cutouts are in `Images/brand/revision6/expressions/`.

For publication, use branch `codex/final-journey-composite` and presentation route `/presentation/2`. The root route still intentionally shows V1; no hosted deployment was performed. Application commit `c27ee3eb075763fbb94e11be539f120bb739aa8d` was pushed and remote-matched; all 226 tracked image blobs, including 127 private originals/studies, match GitHub. The large source archives remain in the existing private GitHub release assets. The production build, lint, 55 presentation contracts and 43 current cinematic checks pass.

## Local development

```bash
npm install
npm run dev
```

Browser QA uses an installed Playwright package and Chromium. Optional `BEEZILLA_PLAYWRIGHT_MODULE`, `BEEZILLA_CHROMIUM_PATH`, and `BEEZILLA_QA_URL` select existing local runtimes. `BEEZILLA_QA_VERSION=2` captures Version 2.

## Public-content boundary

Only files under `public/` and rendered application copy are visitor-facing. Working prompts, private notes, source archives, checksums, and verification evidence are private repository material and must not be uploaded to Poly.
