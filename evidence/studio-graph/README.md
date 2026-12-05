# Studio code graph: first view

Before: Studio had no code graph screen (README "Not built yet").

After: `pymtheg graph index --root <project>`, then `pymtheg studio <project>` →
**Code graph**, driven headless (Chromium for the pinned Playwright) at
1440×900. Screenshots per project: `1-root` (project level, nothing
selected: most connected, strongest ties), `3-folder` (one folder),
`5-symbol` (a file's declarations with one selected: links by kind, source).
`self` is this repository's `src`, `web`, `test` and `docs`.

Timings on the shared dev server (load 100–150; observations, not limits).
"Links" is the first open after an index, which reads the per-index aggregate.

| Project | Files | Links | Nodes painted | Links painted | Folder | File |
| ------- | ----- | ----- | ------------- | ------------- | ------ | ---- |
| restic  | 559   | 64k   | 1.1 s         | 1.9 s         | 0.15 s | 0.4 s |
| nest    | 2.4k  | 173k  | 1.2 s         | 3.5 s         | 0.27 s | 0.3 s |
| self    | 1.3k  | 139k  | 1.5 s         | 2.9 s         | 0.06 s | 0.25 s |
| Vector  | 1.6k  | 408k  | 1.5 s         | 8.6 s         | 0.21 s | 0.4 s |

Across runs under heavier load, Vector's first links paint ranged 7–33 s;
nodes 1.5–6 s.
