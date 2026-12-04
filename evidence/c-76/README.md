# C-76: installed Babel warm-up memory diagnosis

Diagnosis only. Product source is unchanged from `379ea73f`; no PR or heap
increase is proposed. The exact public Babel pin is
`3e887fb0745da8aeaeb519a15434c189c355a2ba`, from `sweep/repos-120.json`.
The input was a copy of the manager's completed C-71 script-free installation.
The copied checkout's tracked source diff was empty. The manager's input and
its evidence were not modified. All installs, builds and runs used the pinned
dev-server environment; no browser or further agents were used.

## Located operation

The production coordinator returns exit 3, `Worker terminated due to reaching
memory limit: JS heap out of memory`. The largest real group has 17,336 roots
among 163 groups over 19,195 captured files. Syntactic validation rebuilds it
with 13,250 roots. Our builds loaded 15,099 and 14,146 files respectively;
these loaded-file totals are observations of this copied installation, not an
assertion of equality to the manager's earlier 15,091 / 14,138 observation.
Only the largest group was selected. No groups were split and no roots,
pins, scores or production diagnostics were changed. This is a diagnostic
subset, not a completed corpus index or coverage measurement.

Sparse synchronous writes locate the first failure in warm-up file 1,556:
`packages/babel-helper-replace-supers/src/index.ts`. Warm-up operation 64,529
is `getReturnTypeOfSignature` for **`looseHandlers.call`**, with UTF-16 source
positions 7424..7634 (method name on line 280). Its `this` parameter is
`Handler & typeof specHandlers`; the returned expression is:

```ts
return optimiseCall(this.get(superMember), thisExpression(), args, false);
```

This is the method in the `looseHandlers` object, not the earlier
`specHandlers` object whose type its `this` parameter names. The preceding
`getSignatureFromDeclaration` completed; the return query never did. Earlier
methods in this same file completed. The instrumented module logs file
boundaries, and individual query boundaries only for this one file.

## Retained work in the active checker

An isolated scratch copy of TypeScript 5.9.3 logs compiler counters every
50,000 created types. At the last completed earlier file it had created
264,553 types and performed 862,380 instantiations. Inside the failing return
query it reached 1,550,000 types, 5,102,977 cumulative instantiations,
564,953 entries in `intersectionTypes`, 56,894 in `unionTypes`, and about
3,983 MiB of JS heap before exit 3. Symbol-link and node-link array lengths
were nearly flat during the later growth. Those lengths are slot maxima,
not counts of live objects.

In the pinned compiler, `getIntersectionType` stores constructed types in the
checker closure's strong `intersectionTypes` Map; the constructed objects
retain constituent types through `.types`. `getUnionType` and generic target
`.instantiations` maps also memoize type objects. The measured growing
intersection cache is therefore a concrete strong retention path in the
**current** checker, while return inference is still active. The failure occurs before this group reaches extraction or resolution.
This is a source-and-counter diagnosis, not a heap-dominator measurement;
it does not quantify every retained byte or prove that one cache owns all
of the heap.

## Diagnostic hypotheses and controls

1. **Fresh library ASTs at validation rebuild.** The documented shared library
   cache can retain a checker, so the scratch variant clears it only when
   discarding a program and replacing its host. It still reaches the same
   operation and exits 3. This does not fix this Babel failure. Heap samples
   around builds vary with GC and are observations, not timing/memory
   assertions or proof that the old checker was live at a particular sample.
2. **Defer eager return inference for explicit `this` intersections containing
   a `typeof` object reference.** This scratch-only variant leaves the AST walk,
   variable queries, syntax validation and later extraction intact. It defers
   just these methods' eager return queries. It passes the original expensive
   query, then reaches another
   return-inference hotspot in the same file: the contextual `boundGet` method,
   positions 10104–10345, line 366, operation 64,541. Its return expression is
   `callExpression(memberExpression(this.get(superMember), identifier("bind")),
   [thisExpression()])`. It also exits 3 with heap exhaustion; this limited
   deferral moves the failure and does not fix it. It is not an accepted
   production change.

`controls.mjs` compares complete analysis records, without column exclusions
or normalization, for baseline, fresh-library and deferral modes independently.
The final fixture has eight files and 2,056 links, covering typed and unknown
receivers, duplicate loose-script names, JS-only syntax failure requiring a
rebuild, a 1,000-function return chain, self-referencing handler `this`, and a
handler whose `this` references a sibling object (the Babel shape). It checks
literal receiver targets and failed syntax in addition to exact equality.
The three analyses build six programs in total; equality passes.

Seven existing resolution tests cover member chains/open receivers,
source-order warm-up/stack containment, whole-file syntax failure,
TypeScript-only JS syntax, structural receiver judgement, failed-file member
sets, and generic `this` receivers. The fresh-library variant passes all seven.
The deferral variant also passes all seven. These controls do not
establish full Babel source/installed equality after a successful index.

A preliminary deferral selected only `typeof` references to the containing
object itself. It did not match Babel's sibling-object `this` reference and
was explicitly cancelled (exit 130); it is preserved as an exploratory run,
not counted as evidence of a fix.

## Ownership boundary

Keep C-69's TypeScript product-source ownership intact until its current work
lands. A subsequent C-76 implementation should own the **eager warm-up query
policy in `index.ts` / `openSession` / `warmProgram` and its source/receiver
regressions**, coordinated with C-69 for any shared checker lifecycle changes.
Do not alter Deno ownership, captured snapshots, group membership, installed
input budgets, link scoring, pins or compiler diagnostics. The rejected
library-cache hypothesis does not justify a `project.ts` cache change here.
Do not patch the installed compiler as a product fix or raise its heap.

Before accepting any warm-up policy change, run full source and installed
analysis to completion with the production coordinator, preserving all
failures and comparing complete stored outcomes and targets. A warm-up-only
stop, an OOM, a cancellation or a wall limit remains unresolved evidence.

## Demand-only diagnostic on the fixed installation

A later scratch build copied the same installed Babel pin and skipped
the entire eager warm-up call. Compiler construction, validation,
extraction and resolution still used the production coordinator. The
installed cold command ran without network on Node 24.21.0 at the
default heap. The TypeScript worker exhausted its heap at 0 of 19,195
files, exited 3 and produced no graph. It took 566.75 s with peak RSS
4,468,584 KiB. Omitting eager queries alone did not complete this pin.

## Diagnostic with Babel's declared compiler

The C-82 installed run prepared the same exact Babel pin with Yarn's
catalog-selected TypeScript 6.0.2. The normal Pymtheg runtime with
TypeScript 5.9.3 exhausted the default heap during cold TypeScript
analysis at 0 of 19,195 files. In a separate scratch copy, the same
compiled Pymtheg entry point loaded the copied Babel checkout's
TypeScript 6.0.2 runtime. The node version remained 24.21.0, the copied
checkout matched the exact tracked pin, and the graph used a new store.
No package build scripts ran.

The original attempt and the alternate runtime both exited 3 at 0 of
19,195 with the same heap exhaustion message. The diagnostic took
610.33 s and peaked at 4,466,404 KiB. It supplied no scored graph.
The alternate runtime's `lib/typescript.js` hash was
`e53f216790b1014215066de6781ec454f08e8ab51cd9988c85cc88f5b4f80d9f`.
This rules out a runtime version substitution as a standalone fix on
this installation.

## Reproduction and evidence

Build the exact base with `npm run build:core` in a named dev-server mirror.
Put copied inputs and isolated runtime builds under `$PYM_SCRATCH`.
`instrument.mjs` takes the path to a **fresh scratch** compiled TypeScript
module; it checks every replacement anchor. It instruments only that file.
`prepare-profile.sh` creates a separate compiler-package copy before applying
`instrument-compiler.mjs`; shared dependencies are never edited.
`run.sh LABEL BUILD [ENV=VALUE ...]` uses the production CLI/coordinator and
records its exit, stdout and resource observations. `C76_STOP=1` stops a worker
only after the chosen group's warm-up completes (exit 76); it is a diagnostic
stage marker, never an indexing success. No heap-size flags are used.

`summary.jsonl` and the compressed structured traces contain only public,
relative corpus paths and counters. Raw machine-specific logs remain outside
Git. `summarize.py` selects structured events; no raw stderr is published.

No production support or contract changed; the support matrix and decision
ledger are unchanged. Both diagnostic hypotheses failed to complete the
largest-group warm-up. Babel indexing remains unresolved at the default heap.

## Follow-up on object methods

A separate scratch copy of the same installed pin deferred the eager return
query for every object-literal method. It deferred 403 queries through file
1,559 and passed both earlier hotspots in `babel-helper-replace-supers`.
It then exhausted the default heap in
`packages/babel-helper-create-class-features-plugin/src/fields.ts`.

A detailed repeat identified warm-up operation 64,589,
`getTypeAtLocation` for the variable `nestedVisitor` on line 184
(UTF-16 positions 6390–6450). Its initializer is
`visitors.environmentVisitor({ ...visitor })`. Heap use was about
1,841 MiB when the query began. Both attempts exited 3 with a worker
memory-limit error. This moves the failure from return inference to
variable inference. The largest group still has no completed index.

The compiler-counter repeat for the variable query reached 1,600,000
types, 5,272,995 instantiations, 583,096 retained intersections and
60,488 unions at about 4,061 MiB of heap. The counts show the same growth
in the active checker's strong intersection cache as the earlier return
query, at a different source construct. The instrumented repeat also
exited 3.

## Isolated warm-up files and compiler comparison

Two scratch runs kept the complete validated program and warmed just one
file in a fresh checker. TypeScript 5.9.3 exhausted the default heap in
both runs. The first stopped in the return query for `looseHandlers.call`
at positions 7424–7634. The second deferred object-method return queries
and stopped in the `nestedVisitor` variable query at positions 6390–6450.
Those queries started at approximately 1,255 and 1,245 MiB of heap
respectively. Neither run needed warm-up from earlier files to reach
the same failure.

A scratch-only TypeScript 6.0.3 comparison kept the same installed pin
and isolated the first file again. It started the same return query at
approximately 2,192 MiB and exited 3 with the worker heap-limit error.
The project compiler dependency and original installed checkout were
unchanged. These runs did not produce scored graphs.

## Demand during extraction

A separate scratch copy of the same installed Babel pin bypassed the
eager warm-up for the largest inferred group. It retained the captured
inputs, syntax validation and the non-returning-flow check. TypeScript
5.9.3 built with 17,336 roots and then rebuilt with 13,250 after syntax
validation. The second program loaded 14,146 files. It entered extraction
with about 2,135 MiB of heap.

The first extraction entered was
`.yarn/plugins/@yarnpkg/plugin-babel-release-tool.cjs`. The worker
exhausted the default heap and returned exit 3 before that extraction
completed. All project scripts stayed disabled and the CLI ran without
network access. The extraction marker identifies the current source
file; the checker may be reading declarations from other files in the
same program. The run has no coverage score.

A second replay traced checker-method entry during extraction and
again returned exit 3. The final call was number 16,555,
`getContextualType` for the unannotated `function (member)` in
`packages/babel-helper-create-class-features-plugin/src/fields.ts`
at line 430, UTF-16 positions 13404–16435. It began at about 1,519 MiB
of heap. The previous contextual query in the same file returned.
The call comes from the program-wide taint walk's callback dependency
rule. Skipping eager warm-up exposed a separate demand for checker
inference during extraction. [Callback dependency rule](../../src/graph/languages/typescript/taint.ts)
