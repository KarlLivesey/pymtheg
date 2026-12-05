# Withholding the external macro name assumption: coverage effect

Same commands as `README.md`, on the 19 finished Rust pins, comparing this
branch with `rust-no-hard-coding` (same session). Link-level diff keyed by
file, kind, name and range.

**Rust Level 2: 42.76% → 40.96%.** 26,526 links left Level 2, none entered
it, no link changed target. The lost links are exactly the links that
carried the `rust-external-macro-name` assumption: each repository's loss
equals its "Assumed L2 links" column on the base branch (ripgrep 269,
dioxus 4,543, actix-web 2,475, embassy 5,553, …).

The lost links include the macro link of an external statement macro such
as `tracing::info!`, because the invocation leaves its own scope open.
A rule that a macro's own path is resolved before its expansion (row 8 of
`evidence/rank-rust`) would return those.
