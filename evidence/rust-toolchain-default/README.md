# Rust toolchain route as the default: evidence

## Disagreements (main `93ee013d`, before this change)

`indexProject` with the Rust route on the six pins where rust-analyzer
disagreed with a source-only definite answer in rank-rust-3, crates fetched,
rust-analyzer 1.98.1. A disagreement is never applied: the source-only answer
is kept and counted (`kept:source-only-differs`).

| Pin | Sites | Kind |
| --- | ---: | --- |
| cberner/redb | 28 | 26 cfg alternatives, source wrong; 2 re-export vs definition |
| ratatui/ratatui | 16 | 15 trait method vs impl method; 1 cfg alternative, source wrong |
| clap-rs/clap | 5 | site in cfg-disabled code, rust-analyzer wrong |
| helix-editor/helix | 5 | cfg alternatives side by side (same shape as clap) |
| actix/actix-web | 5 | site in cfg-disabled code, rust-analyzer wrong |
| BurntSushi/ripgrep | 2 | site in cfg-disabled code, rust-analyzer wrong |

- **Source wrong (27):** a name with two cfg-alternative definitions, used
  at a site under one of the cfgs, gets the definition under the other cfg.
  Example: redb `src/table.rs` `fn entry` under
  `cfg(feature = "experimental-api-5")` uses `Entry`. Source-only gives the
  `cfg(not(...))` 4.x `Entry` in `mod entry_api4`. The right answer is the
  enum at line 1332 under the same cfg, and that is the one rust-analyzer
  gives. ratatui's `Cache` alias in `layout.rs` is the same shape. Fix: narrow
  cfg alternatives by the site's own cfg in the source rule.
- **rust-analyzer wrong (12 confirmed, about 17 by shape):** the site is in
  code disabled by cfg in the route's configuration (default features, host
  target). Examples: ripgrep `version.rs`, the local `features` in an
  aarch64-only function, is answered as the free function `features`.
  actix-test's parameter `config` of a `cfg(feature = "rustls-0_20")`
  function is answered as another `config`. clap's `impl Inner` inside
  `#[cfg(feature = "string")] mod inner` is answered as the `Inner` of the
  `cfg(not(...))` module. rust-analyzer does not lower disabled code, so its
  answers there are name guesses. The same can upgrade an **open** link, so
  the route must withhold answers at sites its configuration disables
  (next change).
- **Granularity (17):** ratatui `Self::block().render(area, buf)` on a
  concrete widget. Source-only names `Widget::render` (the trait method) and
  rust-analyzer names that type's `impl Widget` method. redb `OccupiedEntry`
  is named at the `pub use` in `lib.rs` by source-only and at the struct by
  rust-analyzer. Neither answer is a different function.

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
