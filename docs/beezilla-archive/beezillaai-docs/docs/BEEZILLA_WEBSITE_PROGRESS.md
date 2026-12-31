# BeeZilla product website

Status: website delivered and hosted verification passed; Poly cloud synchronization remains unverified. Source branch: codex/beezilla-website. Route: /beezilla. Updated 2026-09-07 UTC.

| ID | Requirement | State | Evidence |
|---|---|---|---|
| WEB-01 | Consolidated authoritative instruction set and supersessions | verified | BEEZILLA_WEBSITE_INSTRUCTIONS.md; all 31 user-role messages in source conversation independently reviewed |
| WEB-02 | Menu and correct compact head mark | verified | Desktop/mobile menu screenshots; working destinations and pricing preview |
| WEB-03 | Hero copy, counts, diagonal hex split, expressive mascot | verified | One spatial headline, three problems, three benefits, one CTA; desktop/tablet/phone screenshots |
| WEB-04 | Five orchestration bands, one assembly each, correct anatomy | verified | Five alternating bands, complete antennae, no extra board/phone/cord; source crop-border corrections |
| WEB-05 | Board, scroll demonstration, profession selector | verified | Three moving cards, seven functional views, four professions, keyboard/reduced-motion stage controls |
| WEB-06 | Silver laptop subscription footer | verified | Right-facing/downward laptop pose; silver lid; gold product names; no second CTA |
| WEB-07 | Functional navigation/CTA and responsive accessibility | verified | 87 browser assertions; skip link, dialogs/Escape, form-to-board, mobile menu, reduced motion, WebMCP valid/invalid calls |
| WEB-08 | Production build and user-visible runtime verification | verified | npm run lint, npx tsc --noEmit, npm run build pass; desktop 1440, tablet 820, phone 390; actual muted external Chromium flags checked |
| WEB-09 | Same Journey repository upload and verified live preview | verified | GitHub remote SHA matched; Sites version 7 succeeded; 87 checks pass against hosted /beezilla; / and /presentation/2 return 200 |
| WEB-10 | Public-safe Poly reconciliation | local verified; cloud blocked | Seven runtime images/masks match local mounted copies; ReadMe.md, Progress.md and Website.md updated. Poly desktop remains Anonymous/Offline |

Definition of done: all ten items verified at their applicable runtime/deployment steps. Preserve Journey pages and private access. Required copy/counts pass; no overflow, broken images or false live-service claims. Remote source matches; served route responds; public-safe delivery state is saved under //Home/Projects/BeeZillaAI/.

Poly baseline: root and project ReadMe read through existing mounted files. Desktop app reports Anonymous/Offline, so cloud synchronization is not verified; source work continues independently.

## Evidence and service boundary

- Browser script: scripts/qa-beezilla-website.mjs. Local artifacts: outputs/beezilla-website-qa/checks.json and desktop/tablet/phone region and full-page captures.
- Image generation custody: brand/generated/product-website/asset-generation-manifest.json and exact prompts. Three originals are preserved byte-for-byte in public/brand/website. Hero and board use separate native foreground display masks; raw hero was not transparent and is not represented as such.
- Visual defects found through independent review were corrected: mobile hidden heading, row-five bleed, cropped antenna tips, exposed source dividers, tablet gesture targeting, and board control crowding.
- The voice button is an explicitly labeled local idea-to-board preview, not a connected voice/agent service. No microphone capture, payments, external submissions, or account connections are enabled.
- Browser QA used external Chromium with verified --mute-audio and --disable-audio-output. No Codex in-app browser was used. No working external interactive browser connector is available for a user-facing tab handoff.

## Release verification

- Preview: https://the-journey-seven.asdklasdlj.chatgpt.site/beezilla
- Same Journey repository: https://github.com/OWNER-ACCOUNT/BeeZillaAI/tree/codex/beezilla-website
- Deployed application source: 27c422cf83630b257116eb5c6092de7213495729. Pushed successfully to both the requested GitHub branch and the Sites source branch before packaging.
- Sites version 7; terminal succeeded at 2026-09-07T05:01:01Z. Existing owner-only access was verified and preserved; no viewers or groups were added.
- Live browser evidence: outputs/beezilla-live-qa/checks.json; 87 passed, zero failed. Desktop/tablet/phone screenshots visually reviewed after deployment.
- /, /presentation/2, and /beezilla returned HTTP 200. All seven served runtime PNGs match source bytes exactly. Journey route source files were not changed.
- This final record and the origin-scoped verification-header improvement are a follow-up documentation/test-only commit; they do not change the deployed application.
- Local Poly copies: seven byte matches, plus three public-safe project records. Cloud verification is pending the user's Poly sign-in; no cloud completion is claimed. Backups of the previous project records are retained privately under outputs/poly-record-backups/.
