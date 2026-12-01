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
and 29,481 preserved targets. Examples of changed identities include
written `@solidjs/start` subpath symbols such as `router:FileRoutes`
becoming the installed declaration's `FileRoutes`. The aggregate
audit does not classify every transition. These are separate scratch
results for the installer check.
