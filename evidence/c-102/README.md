# C-102: Drizzle's missing generated package exports

Evidence only, from origin/main `c71f0e28`. The manifest's exact Drizzle pin
is `3bcb6a27ec1f4f1602aeeb0af2f5aec61010d72d`. No production or scorer change
is made. The C-88 checkpoint and its mirror are untouched.

## Input and measured attribution

The retained C-82 installed warm graph uses TypeScript module
`58+typescript-5.9.3`. Its release build digest is
`ea70f7853178f4485d4de8fd9484686a3d6bc18f3bc929a522464ab20e748fc3`.
The retained product recomputes to that exact digest. The graph and warm
receipt remain byte-identical to their originals after these read-only
probes; their digests are in `provenance.json`. All 448 captured ORM source
entry files match the copied filesystem bytes. Recipe/config hashes are
in `captured-inputs.json`.

The unchanged production refresh scorer confirms **24,727 unresolved
`external-package` calls**. Lexical import bindings, fluent receiver chains,
constant initializers and the original graph's recorded native `require`
facts attribute the complete cohort:

| Dependency | Calls |
| --- | ---: |
| `drizzle-orm`, through the absent `drizzle-orm/dist` provider | 24,507 |
| `drizzle-seed`, through its separate absent output | 220 |
| Unattributed or present third-party provider | 0 |

The last 115 ORM cases are destructured CommonJS bindings. Their static
module requests come from recorded import facts at the exact argument
ranges, not from assuming that any function spelled `require` is native.
The scope checker distinguishes aliases and local shadowing. Attribution
of a fluent chain names its source dependency, not its final target.

11,322 ORM calls have a dangling child link before the root missing-output
link. They must follow the resolver's upward search; the child target must
not be invented as a provider. C-71's preparation validates such declared
unbuilt links without building them. It does not establish the output's API.
The root ORM link targets `drizzle-orm/dist`; that directory remains absent.
The 220 other calls name `drizzle-seed` and cannot be repaired by an ORM map.

The largest containing directories are `integration-tests` (13,405 calls),
`drizzle-kit` (7,260), and `drizzle-seed` (1,886). The remainder is in the
four adapter/validation packages. Top stored names include `sql` (4,062),
`(expression).notNull` (2,381), `text` (1,943), `int` (1,508), `integer`
(1,435), `(expression).primaryKey` (1,330), and `eq` (1,064). These name
counts are observations; the diagnostic does not resolve by spelling.

## What the captured producer establishes

The captured ORM manifest has no `exports` map. Its main/module/types fields
name publish-root files, while source lives under `src/`. The captured
`drizzle-orm/scripts/build.ts` describes this transformation:

```
entries = glob('src/**/*.ts')
stem = remove src/ and .ts
key = stem == 'index' ? '.' : './' + remove trailing /index
import.types = './' + stem + '.d.ts'
require.types = './' + stem + '.d.cts'
import/default runtime = './' + stem + '.js'
require runtime = './' + stem + '.cjs'
```

It copies the original manifest, replaces `exports`, writes
`dist.new/package.json`, and finally renames `dist.new` to `dist`.
`tsup.config.ts` uses the same entry glob, `bundle:false`, and ESM/CJS
outputs. The declaration config emits from `src` to `dist-dts`, whose files
are copied to both declaration forms. `fix-imports.ts` then rewrites aliases
and suffixes in output imports/exports. `version.ts` also has separate
post-build emits. The outer package command first runs Prisma generation.
None of these package scripts was executed here.

The captured source set contains **448 entries and 447 export keys**.
There is a real collision at `./pg-core/utils`:

- `src/pg-core/utils.ts`
- `src/pg-core/utils/index.ts`

Both files have distinct output paths but write the same export key. The
reducer overwrites the earlier entry. The unordered captured source set
therefore does not prove which export wins. A conservative recognizer must
reject that key; choosing a preferred index or filesystem order is unsound.
There are 446 noncolliding keys. The measured ORM calls request 57 distinct
keys, all noncolliding; none requests the colliding key. The complete 57
requested source/output routes are recorded in `results.json`.

This establishes a finite, conditional path mapping on the captured source
set. It does not establish that the build succeeded, that no additional
inputs altered the glob, that generated declarations equal source types,
or that runtime rewrites preserved every module boundary. The output
manifest and emitted bodies are still absent.

## Conditional declaring-source diagnostic

A pinned compiler control reads the captured sources using C-82's snapshot
host and the ORM's own compiler configuration. It has 448 roots and 496
loaded files. It looks up source exports through the simulated map and
follows all declared overload return types through fluent members. It
creates no `dist`, no fake installed declarations and no modified graph.
This is source-facade evidence, not a replay of all caller programs.

| Source-facade result | Attributed ORM calls |
| --- | ---: |
| One callable source body | 23,182 |
| Declaration/alias only in this bounded probe | 901 |
| Multiple callable source bodies | 269 |
| Missing chain member | 67 |
| Opaque type during the chain | 88 |

For example, all 4,062 `sql` calls reach `src/sql/sql.ts`; all 1,064 `eq`
calls reach `src/sql/expressions/conditions.ts`. The diagnostic reaches
`src/column-builder.ts` for 2,379 `notNull` calls. `primaryKey` has several
different declaring owners across fluent builders and dialect factories;
name-based completion would collapse those distinctions.

The one-body facet is neither an accepted target count nor a gain estimate.
Normal caller configuration, candidate, receiver, failure, interop and
source-first checks have not been replaced. The probe is intentionally
bounded: declaration-only includes aliases it does not follow to a body,
and caller-specific generic instantiation can change a chain result.
The production graph and its score remain unchanged.

## Declaration stripping and controls

The declaration build inherits **`stripInternal:true`** from the root
config. There are 616 AST nodes with `@internal` tags in 232 source files
(the node count is not a count of distinct emitted declarations). Fifty
one-body offers touch a marked implementation body. Another seven touch
an entry containing an internal tag. The remaining 23,125 one-body offers
have neither of those two markers; that still does not certify the emitted
API or the other target guards.

A marked implementation is not automatically a missing public API:
unmarked overload signatures may survive. The control checks both cases.
A hidden exported function/method is removed from declarations while its
runtime remains; public overload signatures survive an internal-tagged
implementation. Thus neither all-source substitution nor blanket dropping
of every marked body is justified.

These controls pass with both the graph compiler (TypeScript 5.9.3) and the
installed package build compiler (5.6.3). They do not claim the complete
emitted declarations of those versions are identical.

`controls.json` also records actual Node CommonJS resolver negatives: a nearer
same-name provider, a wrong-name package installed at that name, and a
plain file provider take precedence over the root dangling link. An invalid
nearer manifest stops with an error. Only the all-dangling case is eligible
for a hypothetical source convention; Node itself still reports missing.
Lexical controls distinguish a parameter shadowing `sql`, an ORM import,
and an unrelated import of the same name. A file/index export collision
is rejected, while unique mappings are retained.

An initial stripping control placed a method tag inline after the class
opening delimiter; it did not exercise the intended leading JSDoc form.
The accepted control uses normal leading JSDoc and checks the emitted text.
That initial diagnostic is not counted as a pass. All raw logs remain in
scratch.

## Implementable hypothesis and ownership boundary

The first plausible change is a **new explicitly assumed unbuilt-entry
convention for this restricted export-map producer**, feeding the existing
workspace-entry machinery. It would not be definite compiler-emit proof.
The assumption must state that the absent output follows the captured
producer and source mapping. A recognizer should:

1. Preserve the installed resolver's selected provider. Refuse nearer
   present, opaque, wrong-name or file providers; follow dangling links
   without treating them as packages. Require the C-71-style same-name,
   declared, plain-path missing publish-directory proof.
2. Recognize the exact finite glob/key/output/manifest-copy/final-rename
   shape from captured inputs. Reject unknown variants and each colliding
   key; do not infer a map from package names or directory conventions alone.
3. Record the manifest, producer/config/source inventory, output key and
   source entry in provenance, with an explicit new build assumption and
   cache invalidation when those inputs change.
4. Carry the actual compiler stripping policy into existing declaration
   guards. Keep all normal overload/candidate, receiver, failed-file,
   source-first and import-condition gates. Do not turn a source-facade
   body count into resolved rows.

The likely production ownership is workspace provider/entry provenance and
its compiler host integration. Call extraction and the scorer need no
name-specific relaxation. A future implementation still needs a matching-ID
full graph replay, preserved unrelated targets, provider negatives and
persisted refresh checks before any gain can be accepted. Arbitrary build
scripts and unconditional source substitution remain outside this hypothesis.

Only `evidence/c-102/` is committed. No source, scorer, lifecycle/build
script, corpus pin or retained working tree was changed; no push, merge,
browser or agent was used. Private paths and full raw site records stay
outside Git.
