# C-96 follow-up on compiling configurations

On pinned Rust 1.98.1 (`48a229ceaefd4985c50990b14116b6d856af0985`),
an exact unqualified crate-inner `register_tool(perfectionist)` paired
with `feature(register_tool)` under the same cfg predicate cannot invoke
the body of a same-name procedural attribute. For a crate that compiles,
the pair is absent when the guard is false and registers the tool when
the guard is true. The registration itself preserves existing item
bindings.

## Why resolution cannot dispatch the procedural attribute

1. The compiler preconfigures crate attributes before expansion. That
   pass expands and filters `cfg_attr`. The registered-tools query parses
   the preconfigured attributes directly. The registration parser accepts
   the single-segment builtin path, requires crate placement and checks
   the unstable feature.
   [Global context setup](https://github.com/rust-lang/rust/blob/48a229ceaefd4985c50990b14116b6d856af0985/compiler/rustc_interface/src/passes.rs#L934)
   · [Preconfiguration](https://github.com/rust-lang/rust/blob/48a229ceaefd4985c50990b14116b6d856af0985/compiler/rustc_expand/src/config.rs#L130)
   · [Registered tools](https://github.com/rust-lang/rust/blob/48a229ceaefd4985c50990b14116b6d856af0985/compiler/rustc_resolve/src/macros.rs#L124)
   · [Registration parser](https://github.com/rust-lang/rust/blob/48a229ceaefd4985c50990b14116b6d856af0985/compiler/rustc_attr_parsing/src/attributes/crate_level.rs#L320)
2. The crate visitor runs `visit_node`, which processes `cfg_attr` and
   repeats attribute selection on the result. `take_first_attr` skips
   builtin names when choosing a procedural attribute invocation, before
   lookup of a candidate implementation. `Attribute::name()` returns
   the single segment, and both `register_tool` and `feature` are in the
   builtin table.
   [Crate visitor](https://github.com/rust-lang/rust/blob/48a229ceaefd4985c50990b14116b6d856af0985/compiler/rustc_expand/src/expand.rs#L2588)
   · [Selection and cfg loop](https://github.com/rust-lang/rust/blob/48a229ceaefd4985c50990b14116b6d856af0985/compiler/rustc_expand/src/expand.rs#L2451)
   · [Builtin exclusion](https://github.com/rust-lang/rust/blob/48a229ceaefd4985c50990b14116b6d856af0985/compiler/rustc_expand/src/expand.rs#L2203)
   · [Attribute name](https://github.com/rust-lang/rust/blob/48a229ceaefd4985c50990b14116b6d856af0985/compiler/rustc_ast/src/attr/mod.rs#L111)
   · [Registration builtin](https://github.com/rust-lang/rust/blob/48a229ceaefd4985c50990b14116b6d856af0985/compiler/rustc_feature/src/builtin_attrs.rs#L187)
   · [Feature builtin](https://github.com/rust-lang/rust/blob/48a229ceaefd4985c50990b14116b6d856af0985/compiler/rustc_feature/src/builtin_attrs.rs#L234)
3. Final macro resolution checks builtin names in the attribute
   sub-namespace and reports conflicts. This check operates on the expanded
   crate and does not enqueue an invocation. The ambiguity classification
   recognizes a builtin and a distinct binding as `BuiltinAttr`.
   [Builtin collection](https://github.com/rust-lang/rust/blob/48a229ceaefd4985c50990b14116b6d856af0985/compiler/rustc_resolve/src/def_collector.rs#L589)
   · [Final resolution order](https://github.com/rust-lang/rust/blob/48a229ceaefd4985c50990b14116b6d856af0985/compiler/rustc_resolve/src/lib.rs#L2081)
   · [Builtin finalization](https://github.com/rust-lang/rust/blob/48a229ceaefd4985c50990b14116b6d856af0985/compiler/rustc_resolve/src/macros.rs#L1088)
   · [Conflict classification](https://github.com/rust-lang/rust/blob/48a229ceaefd4985c50990b14116b6d856af0985/compiler/rustc_resolve/src/ident.rs#L845)

The proc attribute used in the controls emits a sentinel when executed.
The qualified positive control emitted that sentinel and exported only
its generated `Replacement` type. Direct imports in editions 2015 and
2024, a direct import under `no_implicit_prelude`, a cfg-gated import,
and a derive-generated wildcard import all reported E0659 without
emitting the sentinel, even with lints capped at `allow`. The active and
inactive successful controls exported the original `Marker`. A
same-named type and bang macro also preserved it. Active stable
compilation without bootstrap reported E0554. Scoped bootstrap was used
for the diagnostic crate only.
[Compiler fixture](compiler.mjs) · [Compiler receipt](compiler.json)

## Scope of the inference

C-18 already uses compiling configurations when an established outer
macro binding makes a competing glob an E0659 error. It limits that
reasoning to lexical macro identity and keeps ordinary member lookup and
its glob checks. Here the expander's name-based exclusion establishes
the builtin independently of the imports. The earlier C-96
derive-generated competitor demonstrates a compilation failure and
therefore falls outside the successful configurations. This supports a
scratch test of the exact paired form on the pinned compiler.
[C-18 identity rules](../../../../docs/changes/C-18.md)
· [Previous boundary controls](../README.md)

The proof applies to this attribute's effect on item presence. Tool
registration still affects the tool namespace. Every other invocation
and opaque derive keeps its own evidence. Qualified spellings, malformed
lists, non-crate placements and older toolchains require separate proofs.

## Scratch replay

The gate reads the exact pair from a fixed pnpm checkout and verifies
the clean parse, origin position and guard. Each admitted file needs a
matching captured parse digest, Cargo library or binary target and one
verified crate-root placement. The copied build removes that origin
and its inherited presence flags from the file. It uses ordinary
lookups, fallback and memo guards, and leaves every other attribute
subject to the existing opacity rules.
[Scratch gate](gate.mjs)

The single-root control exempted the package-manager library. The
first 234 results matched the reference exactly. Its `add` module
lookup became complete and bound, but the `pnpm_deps_restorer::*`
re-export led to a second copy of the same obstruction. In the
deps-restorer root, `build_graph` still carried `register_tool` opacity
and hit the active-cycle guard 161,860 times. The run spent 5,425,420
entries inside the same active `ResolutionObserver` lookup at the
six-million-entry limit.

The broader scratch run applied the same exact-form proof at all 37
matching crate roots. `ResolutionObserver` returned after 156 entries
and 75 glob-base attempts. It had one captured candidate, the written
trait in `resolution_observer.rs`, and the result stayed incomplete
under remaining opacity.

The first 234 still had identical ordered lookup keys. Of those
results, 147 previously incomplete answers changed and 137 became
complete. The recorded candidate files, identities, kinds and counts
matched at every position. All prior complete results, including 59
with a unique target, matched the original full result digest.

The source-only analysis worker **completed** in 5,817,957 resolver
entries with both C-95 probes active, the 16-variant memo and the
default heap. All 10,578 impl-owner and 2,175,877 link-decision lookup
roots returned. The observed runtime was about 247 seconds under the
existing 300-second guard. The replay did not write a graph store or
produce a coverage score.
[Pinned replay receipt](pnpm.json)

## Reproduction

Use the [C-96 capture procedure](../../README.md#reproduction) on the
pinned server. Start the three builds from identical copies of the retained
C-95 resolver with the helper and presence probes and the C-93
depth correction. Capture one exact-pin analysis request. All replays use those
same worker bytes.

```sh
P=evidence/c-96/register-tool/paired
node "$P/compiler.mjs" "$FRESH_COMPILER_DIR"
for name in reference variant all; do
  resolver="$REPLAY_DIR/$name/dist/graph/languages/rust/resolve.js"
  node evidence/c-96/trace.mjs "$resolver"
  node "$P/prefix.mjs" "$resolver"
done
node "$P/gate.mjs" "$REPLAY_DIR/variant" "$PNPM_COPY"
(
  cd "$PNPM_COPY"
  rg --no-ignore -l 'register_tool\(perfectionist\)' -g '*.rs' pnpm | sort
) >"$REPLAY_DIR/roots.txt"
node "$P/gate.mjs" "$REPLAY_DIR/all" "$PNPM_COPY" "$REPLAY_DIR/roots.txt"
unset NODE_OPTIONS
for name in reference variant all; do
  if [ "$name" = reference ]; then limit=575000; else limit=6000000; fi
  status=0
  C87_MODE=reference C90_MODE=negative C90_RANGE=two-passes C87_FIND_LIMIT="$limit" \
    timeout -s INT -k 20s 300s node evidence/c-87/replay.mjs \
    "$REPLAY_DIR/$name/dist" "$REPLAY_DIR/request.v8" \
    >"$REPLAY_DIR/$name.json" 2>"$REPLAY_DIR/$name.stderr" || status=$?
  printf '%s\n' "$status" >"$REPLAY_DIR/$name.exit"
done
node "$P/compare.mjs" "$REPLAY_DIR"
```
