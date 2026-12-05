# Rust uncovered-link ranking (measurement only)

This is the ranking requested in the Rust rank brief: which Rust language features leave links below Level 2 on the pinned Rust repositories, ranked by how many links each feature costs. It changes no source.

## Command

Run on main `ce84f4d8` on the dev server:

```sh
npm ci && npm run build
# The 20 Rust entries of sweep/repos.json, written to $PYM_SCRATCH/rust.json
node scripts/sweep/run.mjs --manifest $PYM_SCRATCH/rust.json --local-build . --output $PYM_SCRATCH/run.json --parallel 8
# make-rank-export.mjs copies coverage-export.mjs and adds one JSON line per Rust link below Level 2
node make-rank-export.mjs scripts/sweep/coverage-export.mjs scripts/sweep/rank-export.mjs
RANK_DUMP=dump.jsonl node scripts/sweep/rank-export.mjs --results run.json --output cov.json --metadata-root <build>
node rank.mjs cov.json dump.jsonl rank.json
node scripts/sweep/coverage.mjs --results cov.json --scoreboard sb.md   # cross-check
```

The dump uses exactly the exporter's Level 2 test: `resolution === "resolved" || externalIdentity(...).level === 2`. Its line count, 837,687, equals links minus Level 2. The scoreboard script reports the same **Rust Level 2: 43.22%** (median 46.22%). The patched exporter copy was never committed.

## Level 2 per repository

| Repository | Outcome | Rust links | Level 2 |
| --- | --- | ---: | ---: |
| BurntSushi/ripgrep | finished | 39,819 | 66.6% |
| DioxusLabs/dioxus | finished | 150,404 | 50.72% |
| RustCrypto/hashes | finished | 12,911 | 49.72% |
| actix/actix-web | finished | 86,640 | 41.98% |
| alacritty/alacritty | finished | 31,393 | 51.37% |
| cberner/redb | finished | 73,731 | 48.82% |
| clap-rs/clap | finished | 60,771 | 35.1% |
| crossbeam-rs/crossbeam | finished | 34,081 | 56.37% |
| embassy-rs/embassy | finished | 516,430 | 38.43% |
| fjall-rs/fjall | finished | 13,361 | 45.51% |
| helix-editor/helix | finished | 90,583 | 45.33% |
| ratatui/ratatui | finished | 60,424 | 43.42% |
| rust-embedded/cortex-m | finished | 5,531 | 60.75% |
| rust-lang/mdBook | finished | 13,866 | 52.41% |
| rustls/rustls | finished | 70,802 | 33.62% |
| serde-rs/serde | finished | 30,714 | 27.03% |
| swc-project/swc | crashed | 0 | — |
| tauri-apps/tauri | finished | 88,113 | 48.58% |
| tokio-rs/axum | finished | 41,078 | 40.66% |
| tree-sitter/tree-sitter | finished | 54,645 | 46.22% |
| **All 19 finished** | | **1,475,297** | **43.22%** |

swc crashed after 1,892 s with `Worker terminated due to reaching memory limit: JS heap out of memory` (peak 4.98 GB) at `graph analyze typescript: 0/50158`. Its Rust analysis had finished, but the store holds 774,176 Rust links that were never resolved, so it is excluded. This is a TypeScript-analysis memory failure on swc's 50k JS/TS files and is separate from Rust coverage. Embassy is 35% of all links, so the table also gives the mean share per repository.

## Candidate sets under the target link model

There are 2,256 candidate-set (`ambiguous`) links. All of them are cfg or build alternatives: 2,143 have one name and kind in several declarations (same file or sibling cfg files), and 111 are alternative module paths (`#[cfg_attr(..., path=...)] mod`) or a struct/type-alias swap of one name, with 2 exceptions. Under the model, a cfg alternative resolves to every member, so **all 2,256 (+0.15 pp) become RESOLVED with no new analysis**. A further 4,671 links are `trait-dispatch` unresolved: 1,954 store candidate impls, the rest store only a count. These need the declaring trait identified, so they are not counted as free.

## Ranked buckets

Each uncovered link is bucketed by its first stored reason, refined by the stored receiver, attribute and binding facts. *Only blocker* counts links whose other reasons, if any, fall in the same bucket. *Cumulative* adds Level 2 for a link only after every bucket it needs has been fixed, in rank order. It is an upper bound, because a link held by opacity may expose a further blocker once analysed. *Primary-only* counts each link under its first bucket. *Repos ≥1%* counts the repositories where the bucket holds at least 1% of their links.

| # | Feature that left the link uncovered | Links | Only blocker | % of all links | Cumulative L2 | Primary-only | Repos ≥1% / any | Mean repo share |
| ---: | --- | ---: | ---: | ---: | ---: | ---: | ---: | ---: |
| 1 | local variable or parameter in a module with macro-generated items | 67,801 | 67,679 | 4.596% | 47.81% | 47.81% | 14/19 | 3.57% |
| 2 | associated function on a type path that is std, library or unresolved (Vec::new, Command::new) | 64,620 | 6,313 | 4.38% | 48.23% | 52.19% | 19/19 | 4.54% |
| 3 | non-prelude name (own item, explicit `use` or glob import) in a module with macro-generated items | 61,335 | 50,946 | 4.157% | 53.13% | 56.35% | 14/19 | 3.07% |
| 4 | method chained on the result of a call whose target is unresolved (builder or library call) | 56,660 | 56,653 | 3.841% | 56.97% | 60.19% | 18/19 | 4.8% |
| 5 | prelude or primitive name (Option, Err, Vec, Send, u8 …) in a module with macro-generated items | 48,367 | 47,245 | 3.278% | 60.48% | 63.47% | 14/19 | 2.33% |
| 6 | inside a function under a third-party test/main attribute macro (#[tokio::test], #[rstest], #[case], #[actix_web::main] …) | 45,814 | 39,737 | 3.105% | 63.94% | 66.58% | 6/13 | 1.79% |
| 7 | method on a receiver with a written type (Self, parameter, constructor result): same-named checkout methods exist but the type was not proved | 45,118 | 23,419 | 3.058% | 66.27% | 69.64% | 17/19 | 3.14% |
| 8 | `use` of a name in a module with macro-generated items | 39,033 | 28,313 | 2.646% | 68.19% | 72.28% | 13/19 | 1.68% |
| 9 | file not placed in any Cargo target | 34,321 | 34,321 | 2.326% | 70.52% | 74.61% | 6/16 | 4.44% |
| 10 | method chained on the result of a method whose return type is unknown | 32,441 | 32,438 | 2.199% | 72.72% | 76.81% | 15/19 | 2.15% |
| 11 | local variable or parameter reference not proved | 32,370 | 32,370 | 2.194% | 74.91% | 79% | 12/19 | 1.36% |
| 12 | method on a receiver of known type that no checkout declaration provides (std or library method: unwrap, len, into …) | 31,375 | 16,515 | 2.127% | 76.59% | 81.13% | 19/19 | 2.3% |
| 13 | method on an untyped closure parameter | 20,286 | 20,286 | 1.375% | 77.97% | 82.5% | 6/19 | 0.81% |
| 14 | derive name in a module with macro-generated items | 19,294 | 19,294 | 1.308% | 79.28% | 83.81% | 8/17 | 1.05% |
| 15 | cfg-gated declaration may be absent where the caller builds | 17,385 | 4,491 | 1.178% | 81.44% | 84.99% | 3/17 | 1.47% |
| 16 | path through a std or library name whose namespace is unknown (enum variant, module) | 15,462 | 13,231 | 1.048% | 83.76% | 86.04% | 8/19 | 1.28% |
| 17 | inherent method on a generic receiver (impl applicability) | 14,700 | 12,405 | 0.996% | 84.62% | 87.03% | 6/19 | 0.75% |
| 18 | method on a typed receiver: name matches too many checkout methods | 14,433 | 6,819 | 0.978% | 85.44% | 88.01% | 2/14 | 0.37% |
| 19 | method on a variable bound by a pattern (match arm, if let, while let) | 12,511 | 12,511 | 0.848% | 86.29% | 88.86% | 9/19 | 0.98% |
| 20 | inside an item under another third-party attribute macro (#[pin_project], #[async_trait], #[get(..)] …) | 9,359 | 8,606 | 0.634% | 87.04% | 89.49% | 3/11 | 0.59% |
| 21 | method on a variable bound by destructuring | 9,218 | 9,218 | 0.625% | 87.66% | 90.12% | 3/19 | 0.71% |
| 22 | macro call in a module with macro-generated items (std macros such as assert_eq!, format!) | 8,748 | 8,679 | 0.593% | 88.29% | 90.71% | 4/19 | 0.56% |
| 23 | method found only at a later auto-ref/deref probe step | 8,643 | 8,512 | 0.586% | 88.87% | 91.3% | 5/19 | 0.67% |
| 24 | `use` of a library name whose namespace is unknown without the library | 8,430 | 8,430 | 0.571% | 89.44% | 91.87% | 4/19 | 0.66% |
| 25 | method on the result of a generic function call | 8,112 | 8,112 | 0.55% | 89.99% | 92.42% | 1/19 | 0.26% |
| 26 | method on a struct field whose owner type is unknown | 8,051 | 8,018 | 0.546% | 90.54% | 92.96% | 5/19 | 0.64% |
| 27 | inside a checked-in macro_rules body or its arguments | 7,723 | 7,723 | 0.523% | 92.19% | 93.49% | 2/19 | 0.49% |
| 28 | method on a path value (const, static, unit struct) | 6,231 | 6,231 | 0.422% | 92.61% | 93.91% | 1/19 | 0.17% |
| 29 | method on a literal (string, number, char) | 5,387 | 5,387 | 0.365% | 92.98% | 94.28% | 0/19 | 0.43% |
| 30 | associated type or const through a trait or generic (Self::Item, T::Error) | 5,166 | 5,158 | 0.35% | 93.39% | 94.63% | 0/19 | 0.32% |

There are 59 smaller buckets, 79,293 links in all (5.37%). They are listed in `rank.json`. In rank order, the cumulative crosses **90% at bucket 26**.

**One feature dominates.** Macro opacity accounts for 310,943 links (21.08%): items in the module that macros generate, attribute macros on the enclosing item, and tool attributes treated as opaque. Three source-provable rules (top-10 rows 1, 3 and 8, plus the early-resolution rule's derive, macro-call and `#[test]` rows) cover about 201k of them. Only prelude names and attribute-macro bodies need macro source or an assumption.

Another generic gap appears outside the top 10. The tool-namespace attributes `#[rustfmt::skip]` and `#[diagnostic::on_unimplemented]` are treated as opaque attribute macros (3,495 links, bucket "rustc tool attribute"). `parse-attribute-rules.ts` lists `rustfmt`, `clippy` and `diagnostic` as tool namespaces but matches only names without `::`.

## Top 10: samples, rule, risk

Samples are the three lowest hashes of `rank-rust-v1|repo|file|line|target`, one per repository first. Each sample is a pinned source line from the stored snapshot.

### 1. local variable or parameter in a module with macro-generated items: 67,801 links (4.596%)

- tokio-rs/axum `axum/src/middleware/from_extractor.rs:286`: `return Poll::Ready(Ok(res));`
- embassy-rs/embassy `embassy-imxrt/src/clocks.rs:1484`: `return Err(e);`
- serde-rs/serde `serde_derive/src/ser.rs:615`: `field_expr = wrap_serialize_field_with(params, field.ty, path, &field_expr);`

**Rule.** A `let`, parameter, pattern or closure binding in lexical scope is found before any item, so no item, macro-generated or not, can shadow it. Resolve the reference to the binding unless the enclosing function is itself under an attribute macro.

**Wrong-link risk.** None in code that compiles. Bindings that a macro creates are already excluded because macro_rules locals are hygienic.

### 2. associated function on a type path that is std, library or unresolved (Vec::new, Command::new): 64,620 links (4.38%)

- ratatui/ratatui `ratatui-widgets/src/sparkline.rs:899`: `SparklineBar::from(Some(2)).style(Some(Style::default().fg(Color::Red))),`
- helix-editor/helix `helix-term/src/commands/lsp.rs:333`: `location: lsp::Location::new(file.uri.clone(), symbol.selection_range),`
- embassy-rs/embassy `tests/mcxa2xx/src/bin/dma.rs:16`: `static SRC_BUFFER: ConstStaticCell<[u32; BUFFER_LENGTH]> = ConstStaticCell::new([1, 2, 3, 4]);`
- Commonest shapes: attr embassy_executor 9,258, attr tokio 3,755, head Token 2,219, head Vec 2,209, attr test 1,601, head Box 1,396

**Rule.** When the head of a `Type::f` path resolves, through an import or the prelude, to a std or library type and no checkout trait in scope declares `f`, emit a library link naming the crate unit and `Type::f`.

**Wrong-link risk.** Low. It would be wrong only if a checkout extension trait in scope supplies `f`, and that case is checked. 49,248 of these links (76%) are also behind macro opacity and gain nothing until the opacity rules land.

### 3. non-prelude name (own item, explicit `use` or glob import) in a module with macro-generated items: 61,335 links (4.157%)

- helix-editor/helix `helix-tui/src/layout.rs:224`: `Direction::Vertical => first.top() \| EQ(REQUIRED) \| f64::from(dest_area.top()),`
- embassy-rs/embassy `embassy-stm32-wpan/src/wb/fus.rs:113`: `let full_len = image.len() / WRITE_SIZE * WRITE_SIZE;`
- tokio-rs/axum `axum/src/response/sse.rs:711`: `Poll::Ready(Some(Ok(event))) => {`

**Rule.** A name bound in a module by its own item or an explicit `use` cannot be shadowed by a macro-expanded item in the same module, because rustc rejects the duplicate definition (E0428/E0255). A glob-imported name (for example `EQ` from `use cassowary::WeightedRelation::*` in the helix sample) cannot be silently shadowed either: rustc reports a glob import and a macro-expanded name in the same module as ambiguous (`GlobVsExpanded`). Resolve through the existing binding whatever macros sit in the module. Block-level items still need checking per block.

**Wrong-link risk.** None for the type and value namespaces in code that compiles, for own items and explicit `use`. For the glob half, the rustc ambiguity rule must be confirmed before relying on it. The rule does not cover the macro namespace, where textual `macro_rules!` scope can shadow.

### 4. method chained on the result of a call whose target is unresolved (builder or library call): 56,660 links (3.841%)

- embassy-rs/embassy `embassy-time-queue-utils/src/queue_integrated.rs:97`: `let item = unsafe { item_ptr.as_mut() };`
- actix/actix-web `actix-web/src/request.rs:824`: `let req = TestRequest::default()`
- tree-sitter/tree-sitter `lib/binding_rust/build.rs:46`: `config`
- Commonest shapes: method unwrap 8,622, attr tokio 6,314, root Database 6,301, root Command 1,987, root Vec 1,879, method push 1,618

**Rule.** Once the callee resolves, carry its written return type to the next call: `Self`, `Result<Self, E>`, or the signature of a std function read from the pinned toolchain's rust-src.

**Wrong-link risk.** Low once the callee is definite. This is a cascade, so it gains only as callee buckets 2, 7 and 12 are fixed; the stored reason does not record the callee's own blocker.

### 5. prelude or primitive name (Option, Err, Vec, Send, u8 …) in a module with macro-generated items: 48,367 links (3.278%)

- tokio-rs/axum `axum-extra/src/extract/form.rs:36`: `S: Send + Sync,`
- helix-editor/helix `helix-view/src/clipboard.rs:445`: `-1 => Err(std::io::Error::last_os_error()),`
- embassy-rs/embassy `embassy-net-esp-hosted/src/proto/mcu/mod.rs:22800`: `) -> Result<(), IMPL_MICROPB_WRITE::Error> {`

**Rule.** Source alone does not prove this, because a macro-expanded item may legally shadow a prelude name. Generic route: when the macro's source is available (the dependency source or the toolchain route), expand it or check its item names. Otherwise use an assumption-marked rule that an external macro defines only the identifiers in its input, which is the existing `canAssumeMacroScope` rule applied here.

**Wrong-link risk.** Moderate. Without macro source it must stay assumption-marked.

### 6. inside a function under a third-party test/main attribute macro (#[tokio::test], #[rstest], #[case], #[actix_web::main] …): 45,814 links (3.105%)

- ratatui/ratatui `ratatui-core/src/layout/layout.rs:2596`: `#[rstest]`
- tokio-rs/axum `examples/versioning/src/main.rs:22`: `.unwrap_or_else(\|_\| format!("{}=debug", env!("CARGO_CRATE_NAME")).into()),`
- actix/actix-web `actix-http/tests/test_server.rs:1393`: `#[tokio::test(flavor = "local")]`
- Commonest shapes: attr embassy_executor 27,978, attr tokio 11,123, attr rstest 3,489, attr case 3,047, attr crate 2,104, attr futures_test 560

**Rule.** Source alone does not prove this, because an attribute macro replaces its item. Generic route: toolchain expansion (rust-analyzer/SCIP route), or reading the attribute's declaring crate source. Otherwise use an assumption-marked rule that a function attribute macro keeps its body's name bindings. Do not special-case tokio, rstest or embassy.

**Wrong-link risk.** Moderate. Assumption-marked links only. Rewriting macros such as rstest fixtures still keep the parameter and body names.

### 7. method on a receiver with a written type (Self, parameter, constructor result): same-named checkout methods exist but the type was not proved: 45,118 links (3.058%)

- DioxusLabs/dioxus `packages/html/src/file_data.rs:61`: `&& self.last_modified() == other.last_modified()`
- helix-editor/helix `helix-term/src/ui/picker.rs:742`: `if let Some(cell) = surface.get_mut(x, inner.y + 1) {`
- BurntSushi/ripgrep `crates/ignore/src/walk.rs:2636`: `assert!(!dents[0].path_is_symlink());`
- Commonest shapes: attr embassy_executor 4,483, attr tokio 1,902, method len 1,694, attr test 1,309, method iter 1,132, type Vec 1,024

**Rule.** Take the receiver type from `Self` (the impl's self type), an annotation or a constructor's return type. Look up inherent methods and methods of traits in scope. For std receivers such as `Vec` and slices, use the method table from the toolchain's rust-src.

**Wrong-link risk.** Low for inherent methods on checkout types. Trait methods need the full set of traits in scope. 13,466 of these links are also behind macro opacity.

### 8. `use` of a name in a module with macro-generated items: 39,033 links (2.646%)

- RustCrypto/hashes `whirlpool/tests/mod.rs:3`: `use whirlpool::{Digest, Whirlpool};`
- actix/actix-web `actix-multipart/src/test.rs:234`: `use std::convert::Infallible;`
- embassy-rs/embassy `embassy-stm32-wpan/src/bluetooth/mod.rs:24`: `use bt_hci::param::{ConnHandle, Duration, EventMask, LeEventMask, PhyOptions, Status};`
- Commonest shapes: name Spawner 1,165, name Config 833, name defmt_rtt 735, name panic_probe 730, name bind_interrupts 720, name Timer 653

**Rule.** Import paths and macro, derive and attribute names are resolved early. There rustc reports an error when a macro-expanded name would shadow a name from an outer scope ("macro-expanded name vs less macro-expanded name", E0659), or when a glob would shadow an outer or builtin name. So macro output cannot change these resolutions in code that compiles. The same rule also covers derive names (19,294), macro calls (8,748) and `#[test]` (5,053).

**Wrong-link risk.** None in code that compiles. The rustc ambiguity rule (rustc_resolve `MoreExpandedVsOuter` and `GlobVsOuter`) should be confirmed before relying on it.

### 9. file not placed in any Cargo target: 34,321 links (2.326%)

- clap-rs/clap `tests/builder/tests.rs:373`: `check_complex_output("clap-test subcmd value -ff -o=some", SCF2OP);`
- tokio-rs/axum `axum-macros/tests/from_request/pass/override_rejection.rs:30`: `S: Send + Sync,`
- helix-editor/helix `helix-tui/src/widgets/list.rs:21`: `selected: None,`
- Commonest shapes: name assert_eq 1,245, name assert 1,140, name vec 669, name arg 563, name Debug 507, name assert_data_eq 344

**Rule.** No safe generic rule. These are files reached only through a directory-reading macro (`automod::dir!`, 25,039 in clap), trybuild fixture crates and orphan files. Withhold, or place them through toolchain expansion.

**Wrong-link risk.** High if guessed. trybuild `fail` fixtures are meant not to compile.

### 10. method chained on the result of a method whose return type is unknown: 32,441 links (2.199%)

- cberner/redb `src/tree_store/page_store/file_backend/optimized.rs:1073`: `backend.unlock_range(range.0, range.1).unwrap();`
- DioxusLabs/dioxus `packages/fuzz/src/mutator.rs:942`: `let element = elements.len().min(u8::MAX as usize) as u8;`
- BurntSushi/ripgrep `crates/printer/src/summary.rs:618`: `self.summary.wtr.borrow_mut().set_color(spec)?;`
- Commonest shapes: method unwrap 3,953, root Database 1,447, fn regs 1,356, method map 1,347, method read 1,276, method modify 1,152

**Rule.** Carry a method's written return type, with generics substituted, to the next call. Read std signatures (`len` returns `usize`, `borrow_mut` returns `RefMut<T>` with Deref to `T`) from the toolchain's rust-src.

**Wrong-link risk.** Low with correct generic substitution. Deref and auto-ref steps need care.

## Hard-coded library names in src/graph/languages/rust/

| Where | Names | What it does | Removal |
| --- | --- | --- | --- |
| `src/graph/languages/rust/library-registry.ts:18-126` | tokio, serde, clap, rstest, thiserror, defmt, derive_builder, serde_with, schemars, pin-project, pin-project-lite, bitflags, syn, slotmap, digest | Hard-coded macro names, namespaces, release families and implementing crates (`registryMacros`). These macros resolve as known library macros and do not open opaque scope. | Needs a generic replacement: read `#[proc_macro_derive]`, `#[proc_macro_attribute]`, `#[macro_export]` and `pub use` from the dependency's own source (Cargo cache or vendored dir, located through Cargo.lock) or from the toolchain route. Otherwise withhold, and the affected scopes become opaque. |
| `src/graph/languages/rust/library-registry.ts:181-185` | serde, clap | The derive namespace is `multiple` when the `derive` feature is enabled. | Replace by reading the facade's `#[cfg(feature = ...)] pub use` from its source. Otherwise withhold. |
| `src/graph/languages/rust/library-registry.ts:214-231` | bytes 1.11.1/1.12.1, actix-service 2.0.3, ropey 1.6.1 | Hard-coded import namespaces (`registryImportTypes`) for exact releases. | Can just withhold: those imports fall back to `import-export-namespace-unverified`. Generic replacement: item kinds from the library source. |
| `src/graph/languages/rust/macro-catalog.ts:3-44 (used by library.ts:151, library-registry.ts:141,191, resolve-standard-macros.ts:312)` | tracing, log, metrics, anyhow, tokio | Audited macro names with release families (`ecosystemMacros`). Treated as known, scope-neutral library macros. | Needs a generic replacement: read the `macro_rules!` bodies from the dependency source and run the existing macro_rules scope analysis on them. Otherwise withhold, and these call sites become opaque. |
| `src/graph/languages/rust/library.ts:157-159` | thiserror (Error), syn (parse_macro_input), tokio (test, main) | Takes the macro namespace for these names from the registry catalog. | Same as registryMacros: read from the library source, otherwise withhold. |
| `src/graph/languages/rust/library.ts:162-200` | regex-automata, serde, serde_test, proc-macro2, syn | Hard-coded type and module namespaces for named items, for example `serde::de::Visitor`, `proc_macro2::TokenStream` and `syn::DeriveInput`. | Can withhold, at a cost in import-namespace links. Generic replacement: item kinds from the library source. |
| `src/graph/languages/rust/macro-scope.ts:59-71` | automod, concat-idents, duplicate, error-chain, paste, pastey, seq-macro, slint, tonic, uniffi, wit-bindgen | Deny-list (`nameBuildingPackages`) for the generic assumption that an external macro defines only its input identifiers (`canAssumeMacroScope`, resolve-macro-scope.ts:355). | Needs a generic signal from the macro's own source, such as identifier construction (`concat_idents!`, `format_ident!`) or file reads. Otherwise withhold every external macro scope, which costs the assumption-marked links. |
| `src/graph/languages/rust/macro-scope.ts:72-78` | duplicate, paste (besides std include, macro_rules, concat_idents) | Macro names that are always opaque, whichever crate supplies them. | Can just withhold: drop the crate names. The std built-ins are language rules and stay. |
| `src/graph/languages/rust/macro-rules-scope.ts:62-74` | automod, paste, pastey, seq_macro, duplicate (besides std include, concat_idents) | Inside a checked-in macro_rules body, calls to these may introduce unknown names. | Can just withhold: treat any non-std macro call in a macro body as possibly introducing names. |
| `src/graph/languages/rust/resolve-common.ts:166-184 (`"serde"` at :183)` | serde | `#[serde(...)]` counts as an inert item attribute that cannot add trait impls (resolve-trait-risk.ts:178). | Needs a generic replacement: derive helper attributes are inert by language rule, and the helper names come from `#[proc_macro_derive(Name, attributes(helper))]` in the derive crate's source. Otherwise withhold. |
| `src/graph/languages/rust/resolve-ecosystem.ts:66-74` | anyhow | Importing the `anyhow::anyhow` macro does not shadow the `anyhow` crate name in the type namespace. | Replace with the generic namespace rule: a macro-only `use` binding cannot shadow a type or module name. It needs the imported item's namespace from library source. Otherwise withhold. |
| `src/graph/languages/rust/resolve-decide.ts:256-258 and library-audit.ts:14` | thiserror | Evidence-only label `thiserror derive` on withheld-library audit records. | Can just withhold: drop the label. It is audit-only. |

These are language rules, not library hard-coding:

- parse-attribute-rules.ts:41-84: rustc built-in and tool attributes, including `test_case` (rustc's own unstable attribute). These are language rules.
- library.ts:204-214 `proc_macro`, library-std.ts, core-methods.ts and resolve-standard-macros.ts: std, core, alloc and proc_macro are the language's own libraries. The tables are handwritten and should eventually be generated from the pinned toolchain's rust-src.
