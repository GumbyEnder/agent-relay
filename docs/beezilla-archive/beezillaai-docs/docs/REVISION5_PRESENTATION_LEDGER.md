# Revision 5 presentation ledger

Updated: 2026-09-04 UTC

## V2 cinematic correction — current work

Baseline: 48 requirements previously accepted or superseded. The owner's review rejects the last frame treatment and reopens brush quality and shutter coverage. Eight explicit additions below supersede the earlier merged naming beat, yellow frame outlines and simultaneous heading/sheet layout. Source checkpoint: `55ba947`.

| ID | Requirement | State |
| --- | --- | --- |
| BZ-R5-049 | Anthropomorphic intention first, “But everything anthropomorphic was taken.” second | visually/runtime verified: distinct first and second beats |
| BZ-R5-050 | Dissolve the noise/story to black before the yellow domain reveal | visually/runtime verified: intermediate opacity, fully black interval, then domain |
| BZ-R5-051 | Study actual tech brushes and supplied small references; replace generic tiling/stripes with precise interface brushwork | reviewed and implemented: supplied circuit-trace cutout, segmented slashes, registration marks; references in REVISION6_REFERENCES.md |
| BZ-R5-052 | Match the actual Creed two-corner cut; remove yellow perimeter lines | visually/runtime verified: six-vertex source polygon, no outline |
| BZ-R5-053 | Closed blinds completely hide every pixel; artwork fades in during opening | visually/runtime verified: zero magenta leak pixels, all eight initially transparent, intermediate opening opacity |
| BZ-R5-054 | Centered life headline and character sheet occupy the same pinned frame sequentially, not scrolling in together | visually/runtime verified: headline-only, clear interval, sheet-only, fixed position |
| BZ-R5-055 | Extract all 21 original expressions onto real transparent backgrounds, retaining character and symbols | accepted: 21 unique PNGs, real alpha, original opaque RGB, black/white inspection, source unchanged |
| BZ-R5-056 | Visual/motion/alpha QA, preserved V1, GitHub push and recoverable public Poly images | verified: 98/98 browser checks, build/lint, 226 GitHub image blobs match, 99/99 Poly images retrieved exactly; public records reconciled |

Definition of done: all eight verified on desktop/phone and reduced motion, original source images unmodified, zero shutter leaks, no identity spoilers, natural image proportions, all 21 individual cutouts accepted on black/white, passing build/lint/contracts, source pushed and Poly reconciled. GitHub-only delivery; no Sites publish.

Pilot: extract expression 04 (includes detached sweat/exclamation details) using the user-requested native subject-isolation route, then inspect actual PNG alpha and black/white composites before the other 20. Save runtime files in `public/brand/revision6/expressions/` and private provenance in `docs/EXPRESSION_CUTOUTS.json`. At most one targeted pilot correction; no generative redraw of the approved character. Existing PSD layers and previous Apple Vision extraction were inspected first.

Outcome: one targeted pilot mask correction restored detached punctuation. The full review then restored an enclosed white mouth interior from the unchanged source pixels. All 21 cutouts are accepted and reachable in the desktop/phone scroll sweep. No paid generation or character redraw was used. Application source `c27ee3eb075763fbb94e11be539f120bb739aa8d` was pushed and remote-matched. The 99-file public image library totals 28,743,647 bytes; every cloud copy was freshly retrieved and checked by SHA-256. Both public records were baseline-compared before replacement and retrieved byte-for-byte afterward. Private source/studies stayed out of Poly.

## V2 naming stream and angular frames

Baseline: 45 requirements verified or superseded; all three additions are now verified and pushed. Prior source is safely retained at `a62092a`. V1 and archived options remain unchanged.

| ID | Requirement | State |
| --- | --- | --- |
| BZ-R5-046 | Preserve the naming panel design, show many more supplied names moving faster, and fade both edges | visually/runtime verified and pushed: 2,498 source-backed unique names; no spoilers or blank track |
| BZ-R5-047 | Make V2 detail containers more angular with restrained sci-fi/hexagonal background detail | visually/runtime verified and pushed on desktop/phone; unchanged art and centered doors |
| BZ-R5-048 | Move “Finally, we brought it to life.” immediately above the full character-sheet reveal | visually/runtime verified and pushed; one heading above the full sheet; captions/expressions preserved |

Definition of done: all three changes visually inspected on desktop and phone; real-source candidate provenance and motion/fades verified; full sheet, delayed doors, expression motion and reduced motion retained; build/lint and existing contracts pass; public records reconciled and exact source pushed. No new generated media or hosting deployment.

Proof contract: first inspect one desktop naming stream and one detail frame before the full browser sweep. Save captures under `outputs/revision5-stream-polish/`; require moving real names, no empty track, readable foreground copy and undistorted art. Local corrections are permitted; no paid generation batch is involved.

Accepted evidence: 23/23 stream/frame checks at 03:14:20 UTC, 55/55 contracts at 03:14:24 UTC and 33/33 reveal checks at 03:14:40 UTC on the built local Worker. Desktop and phone captures inspected. Application commit `8e350579a16f3e028cdc4018e820395455656622` was pushed and matched with a fresh remote branch lookup. Both public Poly records were compared against their previous version before replacement and retrieved byte-for-byte afterward; all 78 backed-up images remain unchanged. Preview returned HTTP 200 after the push. No Sites deployment.

## V2 reveal polish

Baseline: 41 recorded requirements verified or superseded. Four additions below; GitHub-only delivery remains unchanged. Current source is recoverable at `f38d234` before these edits.

| ID | Requirement | State |
| --- | --- | --- |
| BZ-R5-042 | Stylize the flat four-color study with upward-pointing hexagons and restrained stripes | visually/runtime verified; updated SVG retrieved byte-identically from Poly |
| BZ-R5-043 | Carbon-striped detail doors open later, near the center of each individual image | visually/runtime verified; independent 56%-viewport-center triggers; reduced motion removes doors |
| BZ-R5-044 | First full character reveal shows the complete supplied character sheet, no duplicated BeeZilla heading, with the relatable caption in the lower third | visually/runtime verified on desktop/phone; unchanged supplied pixels; only one sheet |
| BZ-R5-045 | Expression movement begins during entry; hold the preceding sheet halfway through the transition; preserve all expressions, reduced motion, V1, backups and GitHub delivery | verified: 55/55 contracts and 33/33 reveal checks; application `18daf87049006706f8ec518ff745709078af3d4c` pushed and remote-matched; all 78 Poly images retrieved and matched again |

Acceptance: desktop/phone visual captures and exact timing/geometry checks; no page-scroll interception, no stretched/cropped identity sheet, no duplicate sheet fold in V2, all 21 expressions reachable, unchanged V1/archives, passing build/lint and remote push. Four new requirements must pass before this refinement is complete.

Current proof: 55/55 contracts at 03:01:34 UTC and 33/33 dedicated reveal checks at 03:00:39 UTC against the built local Worker on port 4175. Desktop/phone screenshot inspection completed. Palette update continues the owner-approved image backup; its prior Poly bytes were checked before replacement, the new bytes were retrieved exactly, and history remains available.

Final backup: 78/78 images, 27,437,550 bytes, re-retrieved and matched at 03:03:33 UTC. Both public project records were updated and retrieved exactly. All four additions are verified; no hosted deployment was made.

## Meeting handoff and image backup — 2026-09-04 UTC

The owner requested a complete GitHub push and recoverable Poly images, and explicitly approved the desktop upload connection for this backup only. This does not change the standing public-only boundary or authorize publishing the website today.

| ID | Requirement | State |
| --- | --- | --- |
| BZ-R5-039 | Verify current source and every tracked image on GitHub; confirm the production build | verified: source `6b069eb`, 205 image blobs match GitHub, 78 website images plus 127 private originals/studies; fresh build passes |
| BZ-R5-040 | Back up the public website images to Poly and verify recoverable bytes | verified: 78/78 cloud-listed and retrieved; every size and SHA-256 matches; `docs/POLY_IMAGE_BACKUP.json` |
| BZ-R5-041 | Reconcile public Poly records and private repository handoff evidence | verified: both Poly records retrieved byte-for-byte; handoff commit `df0c0aac8ae314497dce3e35c1a64dee912cd5d1` pushed and matched by remote lookup |

Definition of done: GitHub contains the exact current source and image blobs, all 78 eligible images are accepted by Poly and byte-verified on retrieval, public project records describe the actual current state, and the final repository receipt is pushed. Private working studies, prompts, source archives, and internal QA evidence remain only in private GitHub custody.

Backup proof contract: first upload the approved portrait to `Images/brand/chosen-4k-plain-v1.png`; obtain fresh cloud metadata, retrieve it, compare its SHA-256 and size, and inspect its saved bytes. Only then upload the remaining 77 images. One pilot retry is permitted for a diagnosed transport issue; no subjective approval pause is required. Existing files are not overwritten without exact comparison.

Proof outcome: the CLI rejected the relative source path before transfer; using its absolute path resolved the failure. New folders were addressed by returned Poly IDs to avoid mount-path propagation delays. The pilot passed, then all remaining files passed. Exactly 78 public images / 27,436,731 bytes are recoverable from Poly. Private originals and studies remain in GitHub. Project records were replaced only after confirming no concurrent changes, and previous versions remain recoverable in Poly and Git history.

The four retained source archives were also matched byte-for-byte by size and SHA-256 against their existing private GitHub release assets: `TheJoruney.zip` in v1.0.0 and `db7msj.zip`, `znkl15l4ffa6dnpe.zip`, and `sw8xu0j8q6iqpaxl-recovered.zip` in v2.0.0. No source package is only local. No branch merge or hosted deployment was performed.

## V2 story-and-expression refinement

Latest feedback supersedes the earlier V2 yellow-text treatment, nine-detail sequence, construction ending, and small full-sheet expression layout. V1 and historical routes remain intact. No new images are needed if the supplied three-row sheet passes crop and scroll QA; sequential generation is a conditional fallback only.

| ID | Requirement | State |
| --- | --- | --- |
| BZ-R5-033 | Join the anthropomorphic naming thought into one beat; remove “possible” from trademark copy | runtime and visually verified |
| BZ-R5-034 | Yellow #FFC400 background with black type at the V2 name reveal | runtime and visually verified |
| BZ-R5-035 | Separate colors and materials stages; antennae/hands under “Then we began anthropomorphizing.”; gestures/feet/movement/expression under “Finally, we brought it to life.” | runtime and visually verified; four groups/eight images |
| BZ-R5-036 | Remove the together/construction stage and use “Relatable, without the uncanny valley.” at the approved portrait | runtime and visually verified |
| BZ-R5-037 | Three closely cropped expression rows, enlarged and horizontally driven by ordinary vertical scrolling; all 21 expressions reachable | runtime and visually verified; coverage, motion, crop, and idle checks pass |
| BZ-R5-038 | Verify desktop/phone, motion and reduced motion, preserved V1/archives, build and GitHub push | pushed and verified: 429dbb183d21f251a67fe5f3a22ea78469b53dba; remote branch matches |

Acceptance: exact copy, four visual groups/eight independent boxes, no wings/construction in V2, full provided sheet retained without pixel edits, row endpoint/crop/spacing checks, silent external-browser visual review, build, and verified remote push. Baseline: 32 prior requirements (31 verified/reviewed/pushed, one Poly-only blocker); six new requirements in progress.

## Prior V2 visual-review refinement

This supersedes V2's earlier ten-detail order only. V1 and originals 1–7/A–C remain unchanged. Delivery remains GitHub-only.

| ID | Requirement | State |
| --- | --- | --- |
| BZ-R5-026 | V2 name reveal uses original iteration 1's exact #FFC400 accent | superseded by BZ-R5-034: yellow background, black type |
| BZ-R5-027 | “We started with colors.” and flat four-color swatches | runtime and visually verified; four exact flat SVG fills |
| BZ-R5-028 | One new material-sphere image, independently retained and visually inspected | reviewed; 1254×1254 PNG, decoded and checksummed |
| BZ-R5-029 | Colors → materials → antennae → hands → gestures → feet → movement → expression → together; no wings | superseded by BZ-R5-035: four groups/eight details, no together stage |
| BZ-R5-030 | Keep current expression detail; construction becomes “We brought it all together.” immediately before final reveal | superseded by BZ-R5-036: construction removed |
| BZ-R5-031 | Use supplied Imgur bqSZf3r character sheet, unaltered, with correct aspect ratio | runtime and visually verified; exact download hash |
| BZ-R5-032 | Verify V2 desktop/phone, preserve V1/archives, build, and push | pushed and verified: 09d6560f03f12e48df13b1083c60f3e3dcbcd884; remote ls-remote matches |

Refinement acceptance: all seven requirements runtime/visually verified; one generated image saved, decoded, checksummed and inspected; remote GitHub commit verified. One generation attempt is planned for a single square still life of four material spheres (white shell, black joint, silver metal, yellow accent), with no full character or text. Durable original: `brand/generated/revision5/details/materials-spheres-01.png`. The flat palette is code-native SVG, not a generated collage. Feet are retained because the owner explicitly included them in this feedback.

## Definition of done

Revision 5 is complete only when both focused pre-website presentation routes exist, every required fold is visually verified at desktop and phone sizes, the answer remains hidden until each journey endpoint, the actual product website is absent, all eleven retained generated details pass saved-file inspection, and the validated source commit is pushed to the private GitHub repository. The owner explicitly authorized continuation without another approval checkpoint on 2026-09-03, superseding the earlier pilot-approval stop.

Production deployment is outside this revision's current scope. The owner-only Site remains rolled back to immutable Revision 2 / Sites version 4 until a later explicit publish request.

## Scope

| ID        | Requirement                                                                                                                                         | State                       | Evidence                                                                                                                               |
| --------- | --------------------------------------------------------------------------------------------------------------------------------------------------- | --------------------------- | -------------------------------------------------------------------------------------------------------------------------------------- |
| BZ-R5-001 | Preserve the current and historical implementations while creating an isolated Revision 5 branch | runtime verified | Branch `codex/final-journey-composite`; previous routes remain in source |
| BZ-R5-002 | Use the Creed of Champions hard-chamfer button form, recolored flat yellow on black, with no arrow | runtime verified | Exact six-point Creed polygon and computed `rgb(255, 196, 0)` verified by `outputs/revision5-contract/results.json` |
| BZ-R5-003 | Opening uses Journey B's layout without `NEW`, concept, or iteration labels | runtime verified | `outputs/revision5-qa/comparisons/opening.png` |
| BZ-R5-004 | Opening headline reads `The journey started with a name.` | runtime verified | Exact-copy contract check passed |
| BZ-R5-005 | Opening yellow line reads `What makes the result meaningful is not what we did, but what we didn't do.` | runtime verified | Exact-copy contract check passed |
| BZ-R5-006 | Naming fold uses Iteration 1's dense visual field and Journey A's human naming story | runtime verified | `outputs/revision5-qa/comparisons/naming.png` |
| BZ-R5-007 | `Language pass`, `Domain research`, `Mark screening`, and `Memory test` sit above the main naming text without overlap | runtime verified | Desktop and phone naming screenshots plus four-label contract check |
| BZ-R5-008 | Hundreds of candidate names remain visible and the final name is withheld until the naming endpoint | runtime verified | All 404 names render; endpoint checks passed at 50% and 94.5% scroll |
| BZ-R5-009 | Visual-search fold uses Iteration 7's dark-to-light theatrical reveal language | runtime verified | `outputs/revision5-qa/comparisons/visual-reveal.png` |
| BZ-R5-010 | Square isolated details with captions below | runtime verified | V1: five folds / ten images. V2: four titled groups / eight images, one image per box |
| BZ-R5-011 | Source-crop version covers hands, materials, core colours, gestures, antennae, movement, feet, and visor/expression | runtime verified | Ten 1000×1000 assets under `public/brand/revision5/source-details/` add wings and construction to the required set |
| BZ-R5-012 | No full character appears before the final identity reveal | runtime verified | Contract query found zero approved full-character assets inside all five detail folds |
| BZ-R5-013 | Final portrait uses the approved plain-chest chosen image | runtime verified | V1 keeps its original caption; V2 reads “Relatable, without the uncanny valley.” / “BeeZilla” |
| BZ-R5-014 | Character-sheet fold shows the approved sheet prominently without extra explanatory copy | runtime verified | `outputs/revision5-qa/comparisons/character-sheet.png` |
| BZ-R5-015 | Ending presents all expressions with `A language of expression.` | runtime verified | V1 whole sheet; V2 three enlarged scrolling rows, whole sheet for reduced motion |
| BZ-R5-016 | Presentation ends after the expression fold; no actual product website is rendered | runtime verified | Contract found zero benefit, board, or product-hero sections |
| BZ-R5-017 | A compact bottom-right switcher exposes old 1–7, A–C, and both focused versions without covering useful content | runtime verified | Twelve exact links and bottom-right geometry verified at desktop and phone sizes |
| BZ-R5-018 | Version 2 uses separate generated close-up assets rather than a generated collage | runtime verified | Eleven retained independent originals; V2 uses seven generated details plus flat palette, with no source fallback |
| BZ-R5-019 | Generated pilot is one discrete PNG, at least 1024px square, decodable, checksummed, and saved in project custody | runtime verified | `brand/generated/revision5/detail-pilots/hands-01.png`: 1254×1254, 1,013,592 bytes, SHA-256 in generated-media manifest |
| BZ-R5-020 | Generated pilot depicts one isolated BeeZilla detail, preserves the approved design, and contains no logo, text, watermark, full face, or full body | reviewed | Pilot and all nine new originals individually inspected; no logo/text/full body; owner authorized continuation without another approval stop |
| BZ-R5-021 | Desktop and phone layouts have no overlap or horizontal overflow | runtime verified | Both versions inspected at 1440×1000 and 390×844; zero horizontal overflow; square phone frames; mobile sheet crop corrected |
| BZ-R5-022 | Scroll, keyboard, touch, and reduced-motion behavior is verified | runtime verified | 53/53 checks pass against local production Worker at localhost:4175, including verified active audio-mute flags |
| BZ-R5-023 | Final screenshots are compared against the requested source folds and corrected where necessary | reviewed | Five source-vs-final comparisons plus all five generated-detail folds visually compared to saved originals; source wings/visor/movement tightened |
| BZ-R5-024 | Validated source is committed and pushed to the private GitHub repository | pushed and verified | Latest application commit `429dbb183d21f251a67fe5f3a22ea78469b53dba`; GitHub branch head independently read with ls-remote and matches local source |
| BZ-R5-025 | Public-safe Poly progress is reconciled through the owner-approved upload path | verified | Owner approved a desktop exception for this backup; current public records uploaded and retrieved byte-for-byte; 78 website images independently verified |

## Generated-detail pilot contract

- Smallest representative deliverable: one isolated square close-up of BeeZilla's articulated hand and wrist.
- Durable destination: `brand/generated/revision5/detail-pilots/hands-01.png`.
- Objective checks: one file; PNG; minimum 1024×1024; successful decode; byte size greater than 100 KB; SHA-256 recorded.
- Visual checks: only the hand/wrist detail fills the frame; approved white, black, silver, and `#ffc400` material language; exact character identity; no chest emblem, logo, words, watermark, whole face, or whole body.
- Attempt ceiling: two pilot attempts. The pilot passed technical and visual inspection; the owner then directed continuation without further pauses. Nine remaining individual generations are authorized, with saved-file validation after each.

## Current count — cinematic correction

- Total recorded requirements: 56
- Reviewed/runtime verified/pushed or superseded: 56
- In progress: 0
- Blocked: 0
- Not started: 0
- Runtime verified: 55 / 55 current contracts and 43 / 43 cinematic checks against the built local Worker; full desktop/phone sweep clean
- Generated media: 11 accepted, 0 rejected, 0 missing; 11 unique originals; all prompts retained
- Native expression derivatives: 21 accepted, 21 unique hashes, 0 missing; original opaque pixels preserved; full source unchanged
- Production build and lint: pass
- Existing production deployment: unchanged Revision 2 / Sites version 4
- GitHub final application source: `c27ee3eb075763fbb94e11be539f120bb739aa8d`, verified on `origin/codex/final-journey-composite`; all 226 image blobs match
- Poly: 99 accepted, 0 missing, 0 mismatched, 0 remaining website images; both project records reconciled.
- Outstanding scope items: 0. Verified source is pushed, public Poly records reconciled and earlier versions safely retained.

## Revision 5 scope supersessions

The latest owner request narrows the deliverable to two focused pre-website presentations, ending at the complete robot expression sheet. Earlier requests for seven new actual-product-site implementations and twelve concepts per product fold are not part of this revision. Original 1–7 and A–C remain preserved in the switcher. No sub-agents were used for this revision.

The latest instruction to continue without pausing explicitly supersedes the earlier subjective pilot-approval checkpoint. All media-custody, visual, and runtime checks remain enforced.
