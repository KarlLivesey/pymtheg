# Package self imports on the installed Effect pin

The installed Effect pin `4d6ba15caf0df09d5b8c4f23e5b745f80e94baa4`
on preview `adfc233e` has 133,792 stored `deno-import-unverified`
links below `packages/effect/`. They comprise 122,236 calls, 8,117
import links, 3,367 references, 48 extends links and 24 implements links.
[Warm replay](../coverage-120/README.md#provisional-comparisons-from-later-pin-replays)

The root `deno.json` selects manual `node_modules` and includes
`./packages/*` in its workspace. It has no import map.
`packages/effect` has a package manifest named `effect` and a
TypeScript config that includes `src`. The package's checked-in
exports point to source. Its separate `publishConfig.exports`
points to built output.

| Stored import subtype | Links |
| --- | ---: |
| Binding link without a recorded module specifier | 5,629 |
| Explicit module specifier for another package | 593 |
| Effect self specifier outside the narrow scan below | 578 |
| Effect self specifier with an explicit source export and clean captured target | 738 |
| Effect self specifier with a simple source wildcard and clean captured target | 579 |

The last two rows require an exact string export under `./src/`,
or one unqualified subpath under the package's `./*` export, and
a target recorded as clean in the warm graph. They include
`effect` at `./src/index.ts` and `effect/Effect` at
`./src/Effect.ts`. They size direct import sites for the Deno
oracle. Calls and import-binding links require their own proof
from the selected module and declarations. The census leaves
the score intact.
