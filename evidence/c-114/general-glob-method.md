# General conditional-glob diagnostic

This is an evidence-only experiment. The production resolver and module version
are unchanged. The tested build is the retained C-112 `replay-with` prototype:
C-96 plus the C-107 observer and private-foreign alias filter, with the original
glob traversal. It is not a fresh production build of main. The requested main
reference is `3e44ea34caa6a54a65271edb416656e936f54016`; this evidence branch also
contains subsequent diagnostic records. No result here certifies that main's
other resolver changes preserve the observation.

## Hypothesis and authoritative conditions

An impossible glob need not resolve its module path. The scratch change is
inside the existing `perGlob` callback, immediately before `resolveUse`:

```js
if (!possible([
  ...(loc.conditions ?? []),
  ...conditionsFor(l, loc.crate.root),
])) return empty();
```

`loc.conditions` is the current lookup's condition set, already included in its
memo key. The resolver constructs it from the site's own conditions and its
selected owner placement; descent into a module adds that destination's
conditions and retains the accessor's conditions only within the same crate.
`cfg_attr(path)` routes contribute their placement predicates. The placement
control below exercises a call with no written guard whose file route supplies
`flag`.

`conditionsFor(l, loc.crate.root)` is the guard the existing `resolveUse` adds
when resolving this very import. It includes captured import/item conditions,
module-file conditions where applicable, implicit attribute-context handling,
and the resolver's layout uncertainty marker. Using raw `data(l).conditions`
would bypass that handling. A separate conjunction of every possible placement
would incorrectly exclude alternatives. The experiment adds neither such a
conjunction nor a new placement inference.

The patch does not read extra `accessFrom.conditions`. The existing memo key
includes them only for access-sensitive crates. Reading them independently
would expand the cache dependency and needs separate proof. The current lookup
conditions are the conservative, already-keyed boundary. A foreign accessor's
feature spelling is not imported as a new fact about this crate.

The existing bounded cfg solver returns `true` on complexity overflow. Unknown
markers and independent predicates stay possible. The patch does not evaluate
Cargo features or infer relations between distinct unknown atoms. Only a
solver-proved contradiction returns the neutral complete-empty result, before
any target path resolution. Visibility, explicit-import precedence, feasible
suppliers, conditional presence and candidate merging keep their existing code.

## Reproduction

Use a fresh short pinned dev-server mirror and its `$PYM_SCRATCH`, through the
existing workstation helper (or its existing alternate route). Set `BASE` to
the retained C-112 `replay-with` build root and `CAPTURE` to the retained
all-24-recovered request. Their machine paths belong outside Git. Run:

```sh
bash evidence/c-114/general-glob-run.sh "$BASE" "$CAPTURE"
```

The runner verifies the original resolver and request hashes, copies both
inputs into an owned scratch directory, and changes only the copied compiled
resolver. Dependencies and grammars are linked for read-only use. The meter
preserves counters from each resolver invocation during whole indexing.
The graph comparator uses the normal `indexProject` and in-memory store;
compiler controls use pinned rustc directly. Source fixture text and expected
compiler outcomes are in `general-glob-controls.mjs`.

`general-glob-replay.mjs` derives from the existing C-107 replay driver and
records the candidate's omitted-edge count and resolver hash. The analysis
request is deserialized afresh for each process. `general-glob-summary.mjs`
selects public hashes, relative source locations, counters and stops from the
scratch receipts. Retain only that summary, never the captured request or raw
host logs.

Measured runs use Node 24.21.0 with `NODE_OPTIONS` unset, its default heap,
`C107_SCOPED_MODE=filter`, and exactly 16,000,000 `find` entries per replay.
The outer wall guard is 3,600 seconds, followed by SIGINT and a 30-second kill
grace. It is a resource guard, not a correctness assertion. Each replay's
expected diagnostic stop is the deterministic lookup-entry limit.

## Compiler and graph audit

Ten controls cover feasible and contradictory imports, sibling imports,
complementary alternatives, an `any` alternative with a still-feasible second
predicate, independent unknown predicates, private visibility, explicit naming,
and cfg-selected file placement. Twenty-one rustc configurations are checked.
All compiler outcomes are asserted, including the expected E0425 failures.

All graph links are compared, including candidates, targets and recorded
uncertainty. Four controls change one call each:

- `contradictorySibling`: 16 to 6 lookups. The call under `not(flag)` changes
  from unresolved to the sibling `other::hit`. The competing glob requires
  `flag`; rustc accepts both configurations and the active call has one supplier.
- `placement`: 28 to 18 lookups. In `a.rs`, selected only under `flag`, the
  `not(flag)` glob disappears and the unconditional `stable::hit` supplies the
  call. Rustc accepts both file selections. The outer unconditioned
  `selected::run` retains both alternative candidates, and `b.rs` is unchanged.
- `contradictory` and `sibling`: each 9 to 4 lookups. Calls stay unresolved with
  no target or candidates. Their reason changes from
  `namespace/import/alias structure is unknown` to `name-binding-unverified`.
  Rustc rejects the active call with E0425. Removing an impossible import is
  not evidence that a missing name exists.

The other six controls have byte-equivalent normalized graph links. The
complementary alternatives retain both candidates. The independent unknown and
partly feasible `any` guards retain `conditional-name-may-be-absent`. The private
item remains withheld; the explicitly named item keeps precedence. Additional
solver controls assert that an opaque marker and bounded DNF overflow remain
possible, while an ordinary contradiction is excluded.

See `general-glob-results.json` for exact receipts and Bevy stops. These controls
support the narrow omission rule; bounded Bevy replays cannot prove a complete
graph, coverage score, or production integration. Prelude crate-name recursion
at the later `writeln!` lookup remains outside this experiment.

### Check against landed Rust sources

The same ten graph controls, 21 rustc configurations and three solver
checks also passed on copied artifacts from `efe10f3f`, the corrected
Mountpoint build. Its Rust source, grammar and dependency-lock inputs
match main `3e44ea34`. The original emitted Rust resolver on that build
hashes to `7bef8eacb03dce54a4720f49f357e5011b87b4e626f0dd3d3161a10d09b26c29`.
Adding the same scratch guard and counters produced a control report
identical to the original diagnostic after canonical JSON ordering
(`d8e7549d44a1c95375a6b92bb95adeafb53126d2a8cd42bc99e402f93af003c6`).
This check used the reduced fixtures. The Bevy replay still belongs to
the C-112 prototype build described above.

## Rejected preliminary measurements

The first synthetic fixture layout put `lib.rs` outside the conventional crate
root without an explicit library path. Its graph counters were zero, so those
receipts were rejected. All retained controls use `src/lib.rs` and assert an
observed lookup reduction. A preliminary comparator also asserted that no target
could change; the stronger sibling control disproved that expectation. The two
new definite targets were inspected against their source and compiler controls,
and the final comparator asserts these exact changes. Neither preliminary
attempt is counted as passing evidence.

## All-recovered Bevy result

Both fresh replays stop at exactly 16,000,000 entries. The baseline reproduces
34,406 completed post-export lookups and stops inside the `compile_error` call
in `crates/bevy_reflect/src/lib.rs`'s `__macro_exports::auto_register` scope;
the next query is root-scope `remote` in the type namespace with 16 ancestors.

The general guard completes 135,222 post-export lookups. It tests 10,146,438
glob traversals and omits 23. Standard-provenance entries fall from 10,967,575
to 10,934,675 (32,900 fewer), while its 11,389 completed outer lookups are
unchanged. Opacity accumulation, helper stabilization and captured exports
retain their entry and completion counts. Post-export decisions consequently
have 4,726,839 entries available rather than 4,693,939. The archived single-site
control's 135,199 count is a different experiment, not this candidate's result.

The exact new outer stop is `Ordering::Equal`, value namespace, in
`crates/bevy_dev_tools/src/picking_debug.rs`, scope
`impl Display for PointerDebug::fmt`. The next nested query is
`bevy_picking::prelude`, type namespace, at root scope in that same file,
with six active ancestors. The receipt retains the full relative-path stack.
This does not establish that the later prelude crate-name recursion is fixed;
that recursion is outside this diagnostic.

**PASS for the narrow diagnostic.** Compiler-backed controls retain every
feasible alternative they exercise, audit all changed graph targets and
withheld reasons, and show deterministic lookup reductions. The general guard
also passes the original Bevy blockage at the same operation limit.
**Insufficient proof of production integration or a completed Bevy graph.**
Both Bevy runs terminate before analysis returns, so they emit no graph targets,
rows or score; their eventual target/reason differences cannot be audited here.
The result belongs to the fixed all-recovered parse request and scratch
visibility prototype, with default V8 heap limit 4,496,293,888 bytes. No module
version, production source, input checkout or retained diagnostic was changed.

Final validation: all evidence JavaScript passes pinned Node syntax checks and
Prettier 3.6.2; the shell runner passes `bash -n`. Applying the final saved patch
and meter scripts again to a fresh copy of the retained resolver produces a
byte-identical candidate resolver. The retained resolver and request were
rehashed after the experiment and still match their original hashes.
