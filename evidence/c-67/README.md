# C-67 evidence

Main is eeda7a17. The Go pins are the 20 of `scripts/reindex/fetch.mjs`, at the commits of `sweep/repos.json`.

- `pins-against-main.jsonl`: each pin indexed cold by main and by this build (`scripts/reindex/cold-once.mjs`), then compared by `pin-compare.mjs`. Each line gives the pin's Go links, how many changed, and the Level 2 count on each build: links with a checkout target, a library target naming a symbol, or an import naming a library unit.
- `pins-changed.jsonl`: every changed Go link. Each line has the file, range and name, and main's and this build's resolution, target, candidates and library targets, with targets as `file#identity`. `classify.mjs` sorts them into the note's classes.
- `gotypes-check/`: a small Go program (`golang.org/x/tools/go/packages`). For each link it loads the module holding the link's file, finds the selector at the link's range, and prints the object `go/types` binds there, in the graph's identity form. Run it with `go run . <checkout> < links.jsonl`.
- `gotypes-sample.jsonl`: 40 changed links drawn by `sample.mjs` (seed 6701) from the links whose target, candidates or library targets change, with `go/types`' answer. `gotypes-score.mjs` scores them.
- `gotypes-targeted.jsonl`: every link that lost its candidates or whose candidate set changed other than by widening or narrowing, with `go/types`' answer.
- `hop-budget-and-cycles.jsonl`: per pin, the cold run's `go.hopLimit` and `go.lookupCycles` counts (all 0), and its wall time.
- `<pin>.seeded60.json`, `<pin>.seeded60.summary.json`: 60 seeded edits per pin through the MCP worker (`random-edits.mjs --mcp --more-go --gomod-meaning --no-edit-runs`, seeds 6721 restic and 6722 cli/cli). Each edit's run, and then a run with nothing edited, is compared with a cold index: all equal.
- `one-file-edits.jsonl`: body edits of `scripts/reindex/cases.json` and their reverts through the worker (`scripts/resident/mcp-edits.mjs --edits body`), on main and this build. Each line gives CPU, wall time, the files resolved and written, and every count that differs between the builds.
- `suite.txt`: the build, type check, format check, `npm test` and `npm run test:backend`.

## Follow-up after the generic-result corrections

- `review-followup-pins.jsonl` and `review-followup-links.jsonl` repeat the
  same per-pin comparison for `819685dc` and `7016b606`, each merged into
  `6b1339c2`. The `main` and `head` columns emitted by `pin-compare.mjs`
  refer to those two builds, respectively. Every row retains its previous
  target, candidates and library targets. Fourteen rows gain candidates.

- `parametric-results-pins.jsonl` and `parametric-results-links.jsonl`
  compare `d92947e9` and `7ca254c1`, respectively, each merged into
  `6b1339c2`. The rows retain every prior target and candidate. Twenty-four
  gain candidates and 74 change only metadata.
