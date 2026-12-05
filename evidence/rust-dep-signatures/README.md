# Third-party traits in scope, read from dependency source (part 1)

A trait in a locked registry dependency whose source is present now records
the associated functions its body declares and its supertrait paths. A
third-party `use` in scope (or a glob of a third-party module) brings exactly
those method names, with every supertrait's and a re-exported standard
trait's; any other name may be probed past it. A missing source, a trait
whose body holds a macro, or a supertrait the source cannot read still
withholds, as every library import did before.

## Command

As in `evidence/rust-std-table/`, with the server's Cargo cache as
`CARGO_HOME`: main `ba9aa244` against this branch, the 19 finished Rust pins.
Six pins commit no Cargo.lock (embassy, serde, crossbeam, redb, fjall,
cortex-m), so no dependency source is read for them.

## Result

Rust Level 2: **47.42% → 47.46%** (+478 links): ripgrep 254, mdBook 176,
helix 25, alacritty 12, tauri 5, dioxus 3, tree-sitter 2, axum 1. They are
checkout methods (284), std inherent methods (149) and std trait methods
(45) whose probe a known third-party import had withheld (ripgrep's
`use bstr::ByteSlice`, whose trait declares none of the names called).
Site by site: 0 lost, 0 changed targets, 0 new or removed sites, 0 changed
symbol keys. Cold time and peak memory unchanged.

## Wrong-link sample

The 30 lowest `sha256("rust-dep-signatures|repo|file|offset|name")` of the
gained links, one per repository first. All 30 right against the pinned
source: ripgrep `Match::start/end/offset`, `Core::pos/matcher`,
`MmapChoice::is_enabled`, `LineBufferReader::consume_all`, builder chains
(`RegexMatcherBuilder::new().word`, `LineBufferBuilder::new().binary_detection`),
`RefCell::borrow_mut`, `Command::args`, `Path::join`; mdBook `BookTest`
chains; helix `Vec::is_empty`; axum `DebugStruct::finish`; tauri, dioxus and
ripgrep `ToString::to_string`; alacritty `Iterator::enumerate`. In
`searcher/src/searcher/core.rs` the only third-party trait import is
`bstr::ByteSlice` (`bstr-1.x/src/ext_slice.rs:114`, supertrait
`private::Sealed`), which declares none of `pos`, `end`, `matcher`, `start`
or `offset`.
