# Rust std receivers and return types (step 3)

A method call on a std receiver (any std type, primitive or slice) resolves
through the generated table in Rust's probe order: the type's inherent method
at the first step, at the autoref step when no trait in scope takes the
receiver by value, or, for an impl with further bounds, as the probe's only
candidate; then a deref target's inherent method (`Vec` to slice, `String` to
`str`, `PathBuf` to `Path`) when no trait in scope has an item of the name;
then the one std trait in scope with an item of the name. A call's type is
the declared result with the receiver's arguments substituted and a trait's
`<Self as Trait>::Item` read from the receiver's impl, so chains continue.
Std path calls (free functions and a type's one associated function) are
typed from the table, which now also records free-function signatures and
impls that cover every instance under extra bounds.

## Command

Same command and 19 pins as `evidence/rust-std-table/`, this branch against
the steps 1+2 branch (both before the latest main merge).

## Result

Rust Level 2: **41.96% → 42.20%** (+3,480 links, +0.24 points); from main
`3ee15b68`: **41.16% → 42.20%** (+15,357 links, +1.04 points).

| Repository | Level 2 steps 1+2 → step 3 |
| --- | --- |
| BurntSushi/ripgrep | 66.17% → 67.34% |
| DioxusLabs/dioxus | 47.50% → 47.71% |
| RustCrypto/hashes | 47.62% → 48.23% |
| actix/actix-web | 39.24% → 39.34% |
| alacritty/alacritty | 48.79% → 48.94% |
| cberner/redb | 49.54% → 49.68% |
| clap-rs/clap | 37.07% → 37.52% |
| crossbeam-rs/crossbeam | 58.82% → 59.51% |
| embassy-rs/embassy | 38.70% → 38.77% |
| fjall-rs/fjall | 41.24% → 41.42% |
| helix-editor/helix | 43.55% → 43.89% |
| ratatui/ratatui | 40.32% → 40.39% |
| rust-embedded/cortex-m | 61.51% → 62.57% |
| rust-lang/mdBook | 39.99% → 40.85% |
| rustls/rustls | 33.60% → 33.85% |
| serde-rs/serde | 26.21% → 26.28% |
| tauri-apps/tauri | 45.99% → 46.51% |
| tokio-rs/axum | 38.52% → 38.60% |
| tree-sitter/tree-sitter | 43.43% → 43.75% |

Gains: about 3,200 std inherent methods (first step, autoref, bounded sole
candidate, deref targets), about 220 std trait methods (`Iterator` 116,
`Into` 50, `ToString` 22, `ToOwned` 10, `Extend`, `Clone`, `Write`, `Read`),
the rest checkout methods reached through a std call. Site by site against
steps 1+2: 0 lost, 0 changed targets, 0 new or removed sites; 0 changed
symbol keys. Cold time and peak memory within run-to-run noise on the
shared server (total cold time +5%, peak memory flat).

Most remaining std chains stop at an import in scope the module cannot place
(`traitRisk.other`: any third-party trait could compete), at macro opacity,
or at a result naming a method's own type parameter (`map`, `collect`).

## Wrong-link sample

The 30 lowest `sha256("rust-std-returns|repo|file|offset|name")` of the
gained links, one per repository first. All 30 right against the pinned
source: `Result::unwrap` after `fs::write`, `fs::read_dir`, `env::var`,
`TcpStream::connect` and `JoinHandle::join` (`thread::Result` alias), and
`Option::unwrap` after `env::var_os` (2); `Result::map`/`map_err`/
`unwrap_or_else` (4); `Option::unwrap_or_else` after `Option::map`;
`Cell::set`; `Formatter::pad` (`&mut` receiver, `&self` method) and
`Formatter::write_str` (2, inherent before `fmt::Write`); `[T]::binary_search`
and `str::starts_with` through deref; `Path::join` (3, `PathBuf` deref and
`&Path`), `Path::extension`, `Path::file_stem`; `Duration::subsec_nanos`;
`Command::args`; `BTreeMap::into_values`; `String::push`; `Into::into` on a
string literal.
