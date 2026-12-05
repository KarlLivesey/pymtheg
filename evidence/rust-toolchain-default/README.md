# Rust toolchain route as the default: evidence

## Disagreements (main `93ee013d`, before this change)

`indexProject` with the Rust route on the six pins where rust-analyzer
disagreed with a source-only definite answer in rank-rust-3, crates fetched,
rust-analyzer 1.98.1. A disagreement is never applied: the source-only answer
is kept and counted (`kept:source-only-differs`).

| Pin | Sites | Kind |
| --- | ---: | --- |
| cberner/redb | 28 | site in cfg-disabled code, rust-analyzer wrong |
| ratatui/ratatui | 16 | 15 trait method vs impl method; 1 source-only miss |
| clap-rs/clap | 5 | site in cfg-disabled code, rust-analyzer wrong |
| helix-editor/helix | 5 | site in cfg-disabled code, rust-analyzer wrong |
| actix/actix-web | 5 | site in cfg-disabled code, rust-analyzer wrong |
| BurntSushi/ripgrep | 2 | site in cfg-disabled code, rust-analyzer wrong |

- **rust-analyzer wrong (45):** the site is in code that cfg disables in the
  route's configuration. rust-analyzer does not lower that code, so its
  answers there are name guesses. For example, ripgrep's `version.rs` local
  `features`, in an aarch64-only function, is answered as the free function
  `features`. redb's route configuration has `experimental-api-5` on
  (feature unification across all targets), and every redb site is in
  `cfg(not(feature = "experimental-api-5"))` code. There the source-only
  answers (the 4.x `Entry`, the 4.x error variants, the `pub type`
  aliases) are right and rust-analyzer names the api-5 items. Fixed by #310,
  which drops index occurrences inside rust-analyzer's own `inactive-code`
  ranges: with it these pins show 0 disagreements.
- **Source-only miss (1):** ratatui `layout.rs` `Cache` inside a
  cfg(std) `thread_local!` gets the cfg(not(std)) alias. It is the one
  shape found; left as further work.
- **Granularity (15):** ratatui `Self::block().render(area, buf)` on a
  concrete widget. Source-only names `Widget::render` (the trait method),
  rust-analyzer that type's `impl Widget` method.

Command (dev server; a scratch copy per pin):
`node disagree.mjs <tree> <checkout> <store> <workdir>`. It calls
`indexProject(root, registry, store, { toolchains: { rust: true } })` and prints
each `merged` note's `disagreements` with both symbols.

## Route cost on the pins (rank-rust-3 runs, cold, dev server)

The route costs 2–4× wall time and up to 4× peak memory (dioxus: 478 s and
2.2 GiB without it, 1,249 s and 9.5 GiB with it). This is why indexing now
publishes source-only answers first.

## Source first, end to end (ripgrep, cold, loaded dev server)

| Path | Source-only answers ready | Route answers ready |
| --- | ---: | ---: |
| CLI `pymtheg graph index` | 128 s | 376 s (`used`, 4,012 upgraded) |
| MCP: index job, then the server's upgrade process | 109 s | 398 s (`used`, 4,012 upgraded) |

A query during the MCP upgrade answered in 0.3 s (Rust `stale`, pending).
Scripts: `e2e.sh` (CLI with per-line elapsed seconds) and `mcp-e2e.mjs`
(`createGraphJobs`, an index job, a query, `upgrade.exited`, a query).
