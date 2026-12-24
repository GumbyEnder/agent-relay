# BeeZilla 60-image batch — integrity report

Audit completed: 2026-09-05.

## Verified actual state

- Accepted first-fold images: 20.
- Accepted orchestration-fold images: 20.
- Accepted board/lower-fold images: 20.
- Total accepted final images: 60.
- Recorded rejected attempts retained as evidence: 11.
- Final image files in `generated/`: 60.
- Every accepted final file exists and decodes.
- Every accepted final is exactly 1920 × 1080.
- Every accepted raw source file exists.
- Every accepted normalized file's actual byte size matches the manifest.
- Every accepted normalized file's SHA-256 matches the manifest.
- Duplicate accepted SHA-256 hashes: none.
- Every accepted image is embedded separately and in order in `Decision Gallery.md`.
- Private prompts, critiques, checksums, and working artifacts remain local and were not uploaded to Poly, in accordance with the repository privacy boundary.

## Evidence

The authoritative record is `generated/manifest.tsv`. Rejected files and their raw sources are preserved under `rejected/`; accepted normalized files and raw sources are preserved under `generated/` and `generated/raw/`.

