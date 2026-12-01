# Nitro's parent-only workspace link

The fixed Nitro pin is `925c1355988810051163e76baccf361270037ecd`.
The standard installed run reported `playground: nitro` as its only
missing dependency. The playground manifest declares `"nitro": "link:.."`.
Pinned pnpm 11.28.11 created `playground/node_modules/nitro -> ../..`.
That link resolves to the checkout root, whose regular package manifest
names `nitro`. The lockfile's playground importer selects `link:..`.

The installation checker rejected the link text because it consists
entirely of leading parent components. A scratch copy allowed this
shape for explicit `link:` declarations, leaving the exact declared
path, nearest entry, real path confinement and manifest checks in
place. The old checker reproduced the missing dependency on the
retained installation. The scratch checker reported zero missing
packages. The exact parent control passed, and wrong-declaration,
outside-checkout and embedded-parent links stayed missing.

## Exact installed scratch replay

The runner used the retained C-82 graph build `ea70f785`, Node
24.21.0, the default heap and the exact Nitro pin. The scratch installer
digest was
`667b17a1bbddac07d99c395efba2718e29992383eea7843f81e3484a0c6eabbb`.
Pinned installation completed. The whole sweep took 146.823 s.
Cold and warm returned exit 2 for 26 partial files. Synchronization
completed in both phases with zero failed files. Warm reused all
1,128 captured files. The existing exporter accepted the finished
attempt.

| Mode | TypeScript links | Level 2 before D20 | Level 2 with D20 |
| --- | ---: | ---: | ---: |
| Retained source-only reference | 46,888 | 31,692 | 33,580 |
| Scratch installed | 46,888 | 38,215 | 40,063 |

Every stored link site matched across modes. The Level 2 target audit
found 6,788 gains, 305 withdrawals, 3,794 changed target identities
and 29,481 preserved targets. A second comparison opened both retained
stores in SQLite read-only immutable mode and matched each of the 46,888
unique TypeScript sites by file, kind, range, written name and origin.
[Audit script](audit-target-identities.py) · [Receipt](target-identities.json)

| Changed stored identity | Sites |
| --- | ---: |
| Vitest `expect` now names `globalExpect` | 3,278 |
| Same library unit, earlier subpath prefix removed | 205 |
| Same library unit, other identity change | 264 |
| Different library unit or ecosystem | 46 |
| Library symbol now has a checkout declaration | 1 |

Vitest contributes 3,077 calls and 201 imports in the first row. Every
installed target in that group names the same Vitest 5.1.0 provider.
Its `dist/index.d.ts` declares `globalExpect` and exports it as `expect`.
An example of the second row is `@solidjs/start`'s `router:FileRoutes`
becoming `FileRoutes`. The checkout target is the `RouteRules` interface
in Nitro's `declare module "h3/rules"` augmentation. The remaining groups
describe stored identities and still need declaration-level review.

Of the 305 withdrawals, 121 became ambiguous and 184 became unresolved
with reason `external`. Vite accounts for 200 of them, `srvx` for 45 and
`@rspack/core` for 27. These counts describe the exact scratch pair.

### Vite declaration check

The pinned TypeScript 5.9.3 checker read the installed checkout using
its root `tsconfig.json`. All 200 Vite sites joined at their exact graph
ranges, with compiler source text matching the installed graph's capture.
The checker loaded 3,843 files and reported one option diagnostic for
the missing `@cloudflare/workers-types/experimental` type entry.
[Reproduction](audit-vite-withdrawals.mjs) · [Receipt](vite-withdrawals.json)

The 126 unresolved module specifiers each identify Vite's selected
`dist/node/index.d.ts` together with module augmentations from Nitro and
Vitest. The 74 ambiguous named sites select merged interface symbols.
`Plugin` contributes 52 sites and `UserConfig` eight, each with an original
Vite declaration and both augmentations. `ResolvedConfig` contributes
14 sites with its Vite declaration and the Vitest augmentation.

A separate resolver experiment could check whether an installed entry
already selected by module resolution can identify the whole module while
preserving every merged member candidate. This check leaves graph behavior
and D20 scoring unchanged.

A read-only census looked for unresolved import links with reason
`external`, the written name equal to the stored module specifier, and
a quoted namespace in `data.targets`. It found 185 on scratch installed
Nitro, including the 126 Vite sites checked above. The same shape occurs
in the retained C-82 graphs for Storybook (663), Ionic (228), Drizzle
(72) and Effect (28). It occurs zero times on installed Material UI and
source-only Babel. These are candidate sites. The census makes no claim
about what the checker could prove on those other pins.
