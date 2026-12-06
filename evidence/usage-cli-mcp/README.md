# CLI and MCP usage pass (5 December 2026)

**Setup.** `npm pack` of main at 61534115 was installed into an empty folder with `npm install file:…tgz`. The PATH had no Java; node, go and cargo were available. As a new user, ran `init`, `doctor`, `graph index`, `graph status` and the query commands on restic (Go, corpus copy), ripgrep 178cc027 (Rust), hono 676c8f80 (TS) and this repository. Then started `pymtheg mcp` over stdio and asked 10 questions per pin with [`mcpask.mjs`](mcpask.mjs) ([`questions.json`](questions.json)):

```
node mcpask.mjs node_modules/.bin/pymtheg <pin dir> questions.json <pin>
```

Timings are observations on a dev server at load 130–150 on 64 cores.

| # | Finding | Impact | Status |
|---|---------|--------|--------|
| 1 | `path`/`explore` used the result limit (MCP default 20, max 100) as the route-search bound. A direct call was missed: restic `path runBackup → (*Archiver).Snapshot` answered `found:false`. | High: wrong "no route" for agents | PR #317 |
| 2 | MCP `callers`/`callees`: the answer page held only the selected symbol. Callers needed `links`, then `symbols` lookups of 64-hex refs: 3 calls. | High: most common question | PR #323 |
| 3 | The index walks every folder except `.git`, `node_modules`, `.codegraph` and `.pymtheg`. It does not read `.gitignore` and has no exclude setting, so `target/`, `dist/`, evidence and fixtures are indexed. On this repo, 22 deliberately broken fixtures make every answer `incomplete` (exit 2). | High: noise, duplicate names, permanent "incomplete" | Open: changes what the graph contains and the completion fingerprint (also duplicated in `command-snapshot.ts`); needs a decision |
| 4 | `graph index` printed 2 stderr lines per file (1,135 lines for restic). | Medium | PR #311 |
| 5 | A selector differing only in case (`runbackup`) gave `not-found` with an empty list, although docs promise near matches. | Medium | PR #304 |
| 6 | Rust `Type::method` is never a selector; it needs `impl Type::method`. An agent's natural first try is always `not-found`, costing a second call (3 of 10 ripgrep questions). | Medium | Open: documented decision; near matches show the right form |
| 7 | CLI text repeats the full source symbol (range, UTF-16 offsets, 64-hex id) on every link line, adds `Stored details: {json}` lines, and does not sort callees by position. | Medium: hard to read | Open |
| 8 | CLI `path` with a found route still prints about 120 `Possible frontier` lines and `truncated true`. | Medium | Open |
| 9 | MCP replies are the structured JSON repeated as text. A single location takes 2.3 KB, about 1 KB of which is summary and `next` boilerplate repeated on every reply. | Medium: context cost | Open |
| 10 | `--no-sync` printed one line per stale file (559 lines), and warnings listed every file. | Low/Medium | PR #328 |
| 11 | `init` listed each found document twice. | Low | PR #325 |
| 12 | `pymtheg index` says only "Unknown command" (could suggest `graph index`); `graph --help` prints the whole top-level help. | Low | Open |
| 13 | `not-found` and `ambiguous` exit 0. | Low | Kept: tested contract |
| 14 | Cold index (observations): restic 18 s (559 files), ripgrep 50 s (102 files), hono 63 s (460 files), this repo 36 min (2,109 files, 2.9 GB peak). The TypeScript analyze phase prints nothing between 0/N and N/N. | Medium | Open |
| 15 | A `build:core` build reports the store from the packed build as stale (`module-version`), and symbol refs differ between the two builds. | Unclear | To investigate |

**Agent view (30 questions).** With the default limit, 26 of 30 were answered in one call (one restic and two hono questions took a second `graph_result` wait). Locations, ambiguity lists and certainty classes were right wherever checked against source. Misses were #1 (path), #2 (callers needed more calls) and #6 (Rust selectors).

**CodeGraph comparison** (v1.6.2, this repo). `codegraph explore "who calls pathQuery"` answers in one readable call with source, but reports 2 callers: it counts the `import` line. Pymtheg reports the 1 real call, `definite`. Idea taken: put the answer (named callers, call sites) on the first page, which #2 now does. Nothing was copied.

**Trial step: the download question at `init`.** [`init-dependencies.sh`](init-dependencies.sh) runs `pymtheg init --trust` on a terminal ([`ttyrun.py`](ttyrun.py)) on mdBook 7f307f5e with an empty crate cache. It answers "t" for Rust and "n" for TypeScript, then runs a non-interactive `graph index`, and prints PASS/FAIL per check (needs git, python3, cargo and network):

```
evidence/usage-cli-mcp/init-dependencies.sh "node_modules/.bin/pymtheg" <scratch dir>
```

On main f8ec113f, the three fetch checks FAIL (the temp copy fetched nothing). With #482 all eight PASS.
