# Dependency source for workspaces without Cargo.lock

A workspace root with no Cargo.lock now gets its dependency versions the way
Cargo would pick them offline: `cargo generate-lockfile --offline` on a
temporary copy of the manifests, outside the checkout. If no trusted cargo is
on PATH, or it cannot resolve offline, each dependency takes the highest
cached version that meets its requirement and features. The resolve is used
only to choose which cached source to read and records no library version.
It is asked for again on every index run, nothing of it is kept, and the
checkout is never written.

## Command

As in `evidence/rust-dep-signatures/`, with the server's Cargo cache as
`CARGO_HOME`: main `8cb21f9c` against this branch, the 19 finished Rust pins.

## Result

Rust Level 2: **48.94% → 49.43%** (+7,306 links), all on the six pins with
no Cargo.lock: embassy 6,349, fjall 386, serde 332, redb 132, cortex-m 88,
crossbeam 19. By kind: library imports 4,745, std inherent methods 1,391,
library types 672, library macros 193, checkout targets through a std call
175, other library uses 130. Site by site: 0 lost, 0 changed targets, 0 new
or removed sites, 0 changed symbol keys (158,382). Cold time is unchanged
except on the pins that now read dependency source: embassy 889 s → 980 s,
fjall 25 s → 31 s. Peak memory is unchanged.

## Wrong-link sample

The 30 lowest `sha256("rust-no-lock|repo|file|offset|name")` of the gained
links, one per repository first. All 30 are right against the pinned source.
Among them: `critical_section::{Mutex, release}` (embassy-nxp, embassy-rp);
`aligned::{A4, Aligned}`; `::micropb::size::sizeof_int32`; `defmt::info!`;
`embedded_hal_02::spi::Polarity` (a renamed `embedded-hal` 0.2); and
`test_log::test` (an attribute macro). The sample also includes
`lsm_tree::UserKey`, `volatile_register::RO`, `signal_hook::iterator::Signals`
and `syn::token`. It includes `Ordering::Release` (redb,
`use core::sync::atomic::Ordering`) and `Some` (fjall). Both were withheld
before, because an unread dependency could have shadowed them.
