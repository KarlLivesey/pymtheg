# C-100: unresolved `this` calls in the installed Rollup graph

Evidence only, from origin/main `c71f0e28`. No production change is proposed.
The exact Rollup pin is `c728cb2481bc0ef4cc29f59c5a3df2ca01f8e5c1`.
The retained C-82 installed warm graph uses TypeScript module
`58+typescript-5.9.3`. Its build digest is
`ea70f7853178f4485d4de8fd9484686a3d6bc18f3bc929a522464ab20e748fc3`;
recomputing the production build-digest algorithm on the retained product
matches that graph's release receipt exactly. The graph and warm receipt
are byte-identical to their originals after the diagnosis. Digests and
bounded results are in `provenance.json` and `results.json`.

## Measured cohort

The unchanged production refresh scorer confirms 26,996 unresolved
`no-symbol` calls. Precise AST matching at the original stored ranges finds:

| Syntax | Unique stored call sites |
| --- | ---: |
| Ordinary, nonoptional direct `this.member()` | 9,220 |
| Dynamic `this[key]()` | 6 |
| Calls through longer `this` member chains | 8,729 |
| All matched sites | 17,955 |

There are no duplicate file/range sites. The preliminary 9,206 estimate is
14 below the measured ordinary direct-property count. These are different
from the larger this-rooted-chain cohort. All 17,955 sites are in 29 test
or fixture files; zero are in Rollup's `src/` implementation. None is removed
from the scorer or the denominator.

| Cohort | Direct property | Chain | Dynamic key |
| --- | ---: | ---: | ---: |
| Generated parser fixture input | 4,578 | 4,364 | 0 |
| Generated parser expected output | 4,578 | 4,364 | 0 |
| Untyped plugin hooks in tests/config fixtures | 58 | 0 | 0 |
| Deliberately absent fixture members | 4 | 0 | 0 |
| Generated shim expected output | 0 | 1 | 0 |
| Disposal fixture computed keys | 0 | 0 | 6 |
| Missing generated TypeScript API output | 2 | 0 | 0 |

The two large parser files are `module.js` and `_expected.js` under
`test/form/samples/object-tree-shaking-issue-5734/`. They are a generated
parser regression input and expected bundle, not Rollup implementation.
Each contributes 8,942 calls. `match` accounts for 4,688 direct calls across
the pair; `enterOuterAlt` accounts for 2,200. The class extends
`SQLParserBase`, which has no value declaration in the selected program.
The inherited methods therefore have no target declaration. The chain
receivers (`errorHandler`, `tokenStream`, `interpreter`) are untyped.

## Selected compiler programs

The probe reconstructs the selected programs from the captured file texts,
contexts and copied installed declarations using the exact C-82 product's
snapshot host and unchanged production `openSession`, including its warm-up.
Only a named export is appended to a scratch copy to access that private
function. Every stored failure remains absent; syntax validation and target
guards are not relaxed. This is a reconstruction of the compiler programs,
not a claim that native compiler state was persisted in the graph.

| Selected config | Roots | Loaded files | Queried sites | checkJs | noImplicitThis |
| --- | ---: | ---: | ---: | --- | --- |
| `test/tsconfig.base.json` | 10,474 | 10,734 | 17,951 | false | false |
| `test/function/tsconfig.json` | 1,154 | 1,174 | 2 | false | false |
| `test/typescript/tsconfig.json` | 1 | 2 | 2 | false | true |

All 17,955 sites return **zero member-symbol declarations and zero receiver
property declarations**. There is no hidden single declaration for a
fallback to recover in this measured cohort.

The plugin fixtures' `this` types are inferred plugin object literals such
as `{ name: string; buildStart(): void; }`, which do not declare `warn`,
`emitFile`, `getModuleInfo` or the other requested runtime context methods.
A hook spelling and a config filename do not prove which receiver a caller
will supply. The two TypeScript calls import `./dist/rollup`; the selected
snapshot has no files under `test/typescript/dist/`, and its program loads
only the test file and compiler library. The intended generated API context
is unavailable. A type spelling alone is not a declaration proof.

## Narrow controls

Twenty-four production-index/compiler controls cover twelve shapes with
`checkJs=false` and `checkJs=true`. All assertions pass; the results are in
`controls.json`.

- A written base method and an own class method already resolve. With the
  base missing, the own method still resolves and the inherited missing
  method remains `no-symbol`.
- An absent own member remains unresolved. Changing `checkJs` does not
  invent a missing member or runtime base.
- A correctly resolved contextual plugin type, JSDoc `@this`, and an explicit
  TypeScript `this` parameter already provide the declaration. Their arrow
  functions retain that context. A nested ordinary function has a different,
  unknown `this` and remains unresolved.
- Plain plugin literals and the same hook called with two different `.call`
  receivers remain unresolved. An unresolved context import does not provide
  a target merely because the type retains a printed name.
- An ambiguous base remains unresolved. A failed base remains `invalid-code`.
  An unrelated failed script does not prevent the existing proof of an own
  written base method.

The first diagnostic control used extensionless relative type imports in
NodeNext mode. Those imports lacked a declaration. The final positive
controls use the correct `.js` import spelling, resolving to the captured
`.ts` declarations; the missing-import shape remains an explicit negative.
That initial run is retained in scratch and is not the accepted control run.

## Boundary and C-78

No target promotion is justified by these inputs. The largest cohort needs
an absent parser runtime base; the smaller plugin cohort needs a proven
runtime callback receiver/context. `checkJs` alone supplies neither. Existing
explicit context and class-owner proofs already work in the controls. A
name-based fallback would incorrectly resolve intentionally absent members
and hooks that can receive different objects. There is no narrow production
target-completion hypothesis supported by this diagnosis.

C-78's failed-file/library diagnosis remains separate. All seven retained
failed files participate in `test/tsconfig.base.json`, and 17,951 measured
sites retain `no-unseen-declarations`. The other two selected programs do
not request those failed files, yet their four calls also have no member
or property declarations. Removing C-78's library guard would not supply
the missing `this` targets, and this diagnosis does not recommend doing so.
Any future runtime-context proof must still preserve the failed-file,
receiver, candidate-set, declaration and source-target guards.

The original graph, C-82 scratch, C-71 inputs and C-88 branch/mirror remain
unchanged. Heavy work ran on the pinned server at the default heap. No
production source, scorer, corpus pin, installation scripts or package
outputs were changed. No agents, browser, push or merge was used. Raw
sources, full site records and machine-specific logs remain outside Git.
