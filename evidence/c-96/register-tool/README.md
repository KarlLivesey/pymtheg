# C-96 follow-up on crate-level `register_tool`

The pinned compiler, Rust 1.98.1 at
`48a229ceaefd4985c50990b14116b6d856af0985`, accepts the exact pnpm
crate-inner form when the configuration activates it, the feature is
enabled, and the name is unambiguous.

```rust
#![cfg_attr(dylint_lib = "perfectionist", feature(register_tool))]
#![cfg_attr(dylint_lib = "perfectionist", register_tool(perfectionist))]
```

The active control accepted `perfectionist::probe` and preserved a
declared module and the binding it re-exported. A separately compiled
consumer resolved `Marker` and could not resolve `Replacement`. The
inactive configuration preserved the same bindings, including when a
same-name proc attribute was imported. This held for a malformed inner
argument under an inactive guard too. The source parser retained opacity
for the open-ended `dylint_lib` guard and omitted the attribute under
the statically false `any()`. The active unstable control failed on
stable without bootstrap. The harness scoped bootstrap to the diagnostic
crate, with ordinary builds, the proc-macro fixture and all consumer
checks running without it.
[Compiler fixtures](compiler.mjs) · [Compiler and parser receipt](compiler.json)

## Compiler path and controls

The compiler preconfigures crate attributes and expands `cfg_attr`
before collecting registered tool names. The builtin has crate-root-only
placement and parses a list of identifiers. The expander skips
single-segment builtin attributes when selecting procedural invocations.
Later macro resolution can still diagnose a competing binding for the
same spelling.
[Crate preconfiguration](https://github.com/rust-lang/rust/blob/48a229ceaefd4985c50990b14116b6d856af0985/compiler/rustc_interface/src/passes.rs#L934)
· [Conditional attribute expansion](https://github.com/rust-lang/rust/blob/48a229ceaefd4985c50990b14116b6d856af0985/compiler/rustc_expand/src/config.rs#L130)
· [Tool collection](https://github.com/rust-lang/rust/blob/48a229ceaefd4985c50990b14116b6d856af0985/compiler/rustc_resolve/src/macros.rs#L129)
· [Registration parser](https://github.com/rust-lang/rust/blob/48a229ceaefd4985c50990b14116b6d856af0985/compiler/rustc_attr_parsing/src/attributes/crate_level.rs#L320)
· [Builtin invocation exclusion](https://github.com/rust-lang/rust/blob/48a229ceaefd4985c50990b14116b6d856af0985/compiler/rustc_expand/src/expand.rs#L2201)
· [Single-segment name check](https://github.com/rust-lang/rust/blob/48a229ceaefd4985c50990b14116b6d856af0985/compiler/rustc_ast/src/attr/mod.rs#L111)

| Active control                                                                                            | Pinned result                                                                                                                            |
| --------------------------------------------------------------------------------------------------------- | ---------------------------------------------------------------------------------------------------------------------------------------- |
| Explicit proc-attribute import with the exact feature list, a renamed import chain, and a wildcard facade | E0659 ambiguity in each case                                                                                                             |
| Custom derive adding `pub use ::attrs::register_tool;` in a wildcard-re-exported module                   | E0659 ambiguity without any written same-name import in the consumer crate                                                               |
| Qualified proc macro as an outer item attribute or an inner crate attribute                               | Only the generated `Replacement` binding resolved downstream                                                                             |
| Qualified tool lookalike and absolute path                                                                | Failed to register the intended tool in the first case and failed name resolution in the second                                          |
| Bare name, name-value input, numeric argument and path argument                                           | E0539 or E0565                                                                                                                           |
| Empty and multiple-name lists                                                                             | Empty list compiled with an unused-attribute warning. Multiple-name registration compiled. Both are outside the tested one-name boundary |
| Inner attributes in inline and file modules, and an outer attribute                                       | Rejected for placement                                                                                                                   |

These controls require a proof of effective configuration, exact syntax,
crate-root ownership and builtin identity before removing opacity. In
particular, the spelling and absence of written aliases cannot exclude
a competitor emitted by a macro. Qualified attributes, unsupported
forms and sites with unresolved configuration, ownership or effective
attribute identity retain existing handling.
[Compiler and parser receipt](compiler.json)

## Exact pnpm binding assessment

The fixed pin is `ca0618973bc421cbf8a76e30d897ecf43d12029c`. Its
package-manager crate root has the exact guarded registration and
`pub use add::*;`. The re-exported module contains a derive using
`derive_more` and `miette`. The diagnostic compiler fixture shows
that a derive in such a module can publish a same-name proc attribute
through that wildcard. The captured source does not establish what
those derives emit in the configurations that matter. This is a gap in
the builtin-identity proof. The experiment withheld the exemption.
[Crate root](https://github.com/pnpm/pnpm/blob/ca0618973bc421cbf8a76e30d897ecf43d12029c/pnpm/crates/package-manager/src/lib.rs)
· [Re-exported module](https://github.com/pnpm/pnpm/blob/ca0618973bc421cbf8a76e30d897ecf43d12029c/pnpm/crates/package-manager/src/add.rs)
· [Original C-96 trace](../README.md)

The observed root has one captured crate-root placement in edition
2024, 22 wildcard imports, zero captured aliases named `register_tool`
and no entry for that spelling in the captured macro inventory.
`#[derive(Debug, Display, Error, Diagnostic)]` was recorded as an
opaque origin in the `add` scope of a cleanly parsed file.

The reference and read-only assessment ran on identical worker input at
the default heap with both C-95 probes active. All 234 completed
impl-owner results matched in order, with the same digest across both
runs. Both reproduced C-96's 575,000-entry checkpoint in
`ResolutionObserver` at impl-owner root 235, with 372 entries and 363
glob-base attempts in the active root. Helper absence skipped 2,098
lookups, including 707 during presence. No exemption was applied, so
there is no later cutoff, completed graph or score from this follow-up.
[Bounded replay receipt](pnpm.json)

## Reproduction

On the pinned server, build the production parser from `26eecd09`
with its dependencies and grammar. Run the compiler and parser
controls in a fresh scratch directory.

```sh
node evidence/c-96/register-tool/compiler.mjs "$FRESH_COMPILER_DIR" "$MAIN_DIST"
```

Follow the C-96 reproduction to capture a fresh exact-pin source-only
analysis request with the corrected contextual depth accounting.
Use independent copies of the scratch resolver with both C-95 probes
active and instrument each with `trace.mjs`. Add the read-only
binding assessment to one copy after the common trace.

```sh
node evidence/c-96/register-tool/assess.mjs \
  "$ASSESSED_BUILD/dist/graph/languages/rust/resolve.js"
unset NODE_OPTIONS
for build in "$REFERENCE_BUILD" "$ASSESSED_BUILD"; do
  C87_MODE=reference C90_MODE=negative C90_RANGE=two-passes C87_FIND_LIMIT=575000 \
    timeout -s INT -k 20s 300s node evidence/c-87/replay.mjs "$build/dist" "$REQUEST"
done
```

Save stdout and stderr as `reference.json`, `reference.stderr`,
`assessed.json` and `assessed.stderr` in the directory containing
`request.v8`. Run `node evidence/c-96/register-tool/compare.mjs "$REPLAY_DIR"`
to compare the traces and print the receipt. A new capture can change
project IDs and digest values.
