# Rust method probe: later steps and bounded impls (rule 1)

Command, on the dev server, main `22ae11cc` against this branch, the 8 Rust
repositories of `evidence/compare-2026-12-05/repos.json`:

```sh
node scripts/sweep/run.mjs --manifest rust8.json --local-build . --output run.json --parallel 8
node scripts/sweep/coverage-export.mjs --results run.json --output cov.json --metadata-root <build>
node scripts/sweep/coverage.mjs --results cov.json --scoreboard sb.md
```

Rust Level 2: **46.16% → 46.59%** (+1,389 links). Re-measured after main
gained #225 and #239 (main `9d3854b1`): **42.86% → 43.29%** (+1,380 links,
the same sites less one in fjall; 0 lost, 0 changed). Site by site, comparing
every Rust link in both stores: 0 lost, 0 changed target, 0 new or removed
sites.

| Repository | Gained | Level 2 before → after |
| --- | ---: | --- |
| helix-editor/helix | 1,249 | 45.39% → 46.77% |
| BurntSushi/ripgrep | 134 | 66.60% → 66.94% |
| serde-rs/serde | 4 | 27.03% → 27.04% |
| alacritty/alacritty, fjall-rs/fjall | 1 each | unchanged at two decimals |
| ratatui, mdBook, axum | 0 | unchanged |

Gains by former reason: inherent-applicability-unverified 1,290,
later-probe-step 63, receiver-type-unverified 36.

rustc 1.98.1 check: an inherent candidate whose impl bound fails is dropped
and a trait method of the same name is selected (`trait a`); a method's own
`where` bound does not drop it (E0277).

Wrong-link sample: the 30 lowest `sha256("rust-methods|repo|file|line|name")`
of the gained links, one per repository first. All 30 are right against the
pinned source: helix `Range::new` (12 sites, `crate::Range` re-exports
`selection::Range`), `Selection::new`, `Compositor::new`, `Text::new`,
`Popup::new`, `RegisterValues::new`, `Rect::new`, `Paragraph::new(..).wrap(..).scroll`;
ripgrep `SearcherTester::..test` (2), `IgnoreBuilder::new().add_custom_ignore_filename`,
`self.core.pos`, `self.core.after_context_by_line`; serde `remote::TuplePriv::new`;
fjall `self.poison` in `Drop::drop`; alacritty `self.alive_duration`.

Main remaining blocker for later-probe steps: a library import in scope whose
kind is unknown could be a trait with a blanket impl, so the step stays
withheld (`traitRisk.other`).
