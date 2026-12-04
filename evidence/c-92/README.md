# C-92 · Drizzle generated workspace entries

The retained installed graph for the fixed Drizzle pin has 24,727
unresolved calls whose first reason is `external-package` and 21,521
whose first reason is `no-symbol`. The integration test tree contains
13,081 and 19,697 of those calls respectively.
[C-71 replay provenance](../c-71/review-7/)

The root declares `drizzle-orm` as `workspace:./drizzle-orm/dist`. The
installed workspace links to the generated directory, which is unavailable
under the script-free preparation. The checked-in build enumerates
`src/**/*.ts`, removes a terminal `/index` from package subpaths, and
writes import, require and declaration exports. The source package also
uses `~/` for private imports. Its build rewrites those imports relative
to the emitted locations. Integration tests use their own `~/` mapping
for test files.
[Workspace manifest](https://github.com/drizzle-team/drizzle-orm/blob/3bcb6a27ec1f4f1602aeeb0af2f5aec61010d72d/package.json) ·
[Export generator](https://github.com/drizzle-team/drizzle-orm/blob/3bcb6a27ec1f4f1602aeeb0af2f5aec61010d72d/drizzle-orm/scripts/build.ts) ·
[Alias rewriter](https://github.com/drizzle-team/drizzle-orm/blob/3bcb6a27ec1f4f1602aeeb0af2f5aec61010d72d/drizzle-orm/scripts/fix-imports.ts)

The pinned TypeScript 5.9.3 checker was run against four existing calls in
the exact installed checkout. The diagnostic generated 447 possible
export keys from tracked source. It used the 446 with a unique source
file and skipped the collision at `drizzle-orm/pg-core/utils`.
All adjustments were confined to compiler options in memory.

| Existing call | Pinned configuration | Source aliases added | Source and owning aliases added |
| --- | --- | --- | --- |
| `singlestoreTable` | No declaration | Checkout table declaration | Same declaration |
| `sql` template | No declaration | Checkout SQL declarations | Same declarations |
| `db.insert` | No declaration | No declaration | Checkout SQLite database declaration |
| `db.insert(...).values` | No declaration | No declaration | Checkout insert-builder declarations |

The last two calls depend on the library's internal `~/` imports as well
as its package entry. The consumer mapping stays in use for test files.
The diagnostic scopes the alternative mapping to `~/` imports from the
library's tracked source directory.
[Checker and stored-link receipt](compiler.json)

The integration census uses each stored file, callee name and exact
UTF-16 range to find one compiler node. The two programs cover the files
from both unresolved-call groups. Of 13,038 matched `external-package`
sites, 12,818 gained a declaration in tracked library source. Of 17,683
matched `no-symbol` sites, 17,205 gained one. A site counts only when all
declarations returned for that symbol are in one tracked source file.
[Integration census](census.json)

These are compiler bindings. Recovered graph rows remain unmeasured.
A product change would need verified workspace
edge and source-entry evidence, precedence for installed exports, a
collision rule, and correct project-specific resolution for checked-in
library aliases. The production graph, manifests and checkout were
unchanged.

Run on the pinned server against the retained C-71 installed sweep.
Use the sweep's actual scratch directory and the raw results file with
its verified attempt receipts.

```sh
unset NODE_OPTIONS
node evidence/c-92/diagnose.mjs "$SWEEP_SCRATCH" "$RESULTS_JSON"
```

Add `--census` to repeat the exact call-site comparison for the two groups.
