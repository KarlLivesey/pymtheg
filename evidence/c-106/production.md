# C-106 production: Nitro's parent-only workspace link

The product change is in `scripts/sweep/install.mjs`. pnpm writes a link
made only of `..` segments when a workspace declares a `link:` dependency
on a parent workspace. Nitro's `playground` declares `"nitro": "link:.."`,
and pnpm 11.28.11 writes `playground/node_modules/nitro -> ../..`.

The checker now reads that link text for an explicit `link:` dependency
only. The existing checks still decide the result. The nearest
`node_modules` entry must be the link, and its lexical target must be
exactly the declared path. The entry's real path must equal the declared
directory's real path, inside the checkout's real root. That directory
must hold a plain-file `package.json` or a loadable index file. Other
dependency conventions do not read ascending-only link text, and links
with an embedded, trailing or `.` segment are still refused.

## Regression

The new test in `scripts/sweep/install.test.mjs` builds the Nitro shape.
It checks the exact parent link, the wrong ascending link (`..`), the
outside link (`../../..`) and five malformed or embedded-parent spellings.
It also covers the nearest-entry rule and mismatched declarations
(`link:../..`, `link:./`, `link:../apps`). Finally it checks a
`workspace:*` dependency behind an ascending link, an aliased
`node_modules` outside the checkout and a root manifest that is a link.

On the base installer (`0855aa70`) the test fails at the exact-parent
assertion, reporting `playground: nitro` as missing. It passes on the
candidate. [TAP output](production-regression.txt)

On the dev server, the pinned build passed, `npm run format:check` passed,
and the sweep suites passed 74 of 74 tests. The suites were
`scripts/sweep/*.test.mjs` and `test/sweep-*.test.mjs`, run with the
`npm test` isolated configuration.

## Exact Nitro sweep

Pin `925c1355988810051163e76baccf361270037ecd` was run from
`sweep/repos-120.json` with `--local-build` from the candidate tree. The
build digest was `a3a8b60933ae0fe31b95c02753e7806ac32e69ed7c49d5038b9d5afde11dff7a`.
The runs used Node 24.21.0 with the default heap and a 3,600 s limit. The
source-only and installed runs used separate scratch folders.

The installed run used pnpm 11.28.11 with `--frozen-lockfile`,
`--ignore-scripts` and `--ignore-pnpmfile`, and it recorded `installed`.
On that retained installation the base checker returns
`["playground: nitro"]`, while the candidate checker returns `[]`. The
playground link reads `../..`.

| Mode | Cold | Warm | Partial files | Failed | Warm unchanged | TypeScript links | Level 2 before D20 | Level 2 with D20 |
| --- | --- | --- | ---: | ---: | ---: | ---: | ---: | ---: |
| Source-only | exit 2 | exit 2 | 173 | 0 | 1,128 | 46,888 | 31,692 | 33,580 |
| Installed | exit 2 | exit 2 | 26 | 0 | 1,128 | 46,888 | 38,215 | 40,063 |

Exit 2 comes from partial files, and both phases synchronized with zero
failed files. All 26 installed partial files are also partial in the
source-only run. [Partial file lists](production-partial-files.json)

The Level 2 before-D20 figures come from the standard
`coverage-export.mjs --refresh` exports. The with-D20 figures come from
the target audit below. Both exports accepted their finished attempt.
[Source-only record](production-source-results.json) ·
[Installed record](production-installed-results.json) ·
[Source-only export](production-source-export.json) ·
[Installed export](production-installed-export.json)

These timings are observations only. Source-only took 46.208 s of wall
time, with a 36.829 s cold index, a 1.462 s warm index and a peak of
1,289,640 KiB. Installed took 125.337 s of wall time, with an 83.757 s
cold index, a 1.936 s warm index and a peak of 3,765,576 KiB.

## Target audit

`production-target-audit.py` opens both retained stores read-only and
immutable. It matches every one of the 46,888 TypeScript sites by file,
kind, range, written name and origin.
[Script](production-target-audit.py) · [Receipt](production-target-audit.json)

| Transition | Sites |
| --- | ---: |
| Preserved | 29,481 |
| Gain | 6,788 |
| Changed identity | 3,794 |
| Withdrawal | 305 |
| Open in both | 6,520 |

| Changed identity | Sites |
| --- | ---: |
| Vitest `expect` now names `globalExpect` | 3,278 (3,077 calls, 201 imports) |
| Same library unit, earlier subpath prefix removed | 205 |
| Same library unit, other identity change | 264 |
| Different library unit or ecosystem | 46 |
| Library symbol now has a checkout declaration | 1 |

Of the 305 withdrawals, 121 became ambiguous and 184 became unresolved
with reason `external`. Vite accounts for 200 of them, `srvx` for 45,
`@rspack/core` for 27 and `h3` for 13. The remaining 20 come from Rollup
plugins (12) and the others listed in the receipt (8).

### Vite declaration check

`production-vite-check.mjs` loads the installed checkout's root
`tsconfig.json` with the repository's pinned TypeScript 5.9.3. All 200
Vite withdrawals joined at their exact graph ranges, with none left
unverified. The program loaded 3,843 files. It reported one option
diagnostic: the type entry `@cloudflare/workers-types/experimental` is
missing. [Script](production-vite-check.mjs) · [Receipt](production-vite-check.json)

- **126 whole-module imports, unresolved.** Each names Vite's
  `dist/node/index.d.ts` together with the module augmentations in
  Vitest's `dist/config.d.ts` and Nitro's `src/build/vite/types.ts`.
- **74 genuinely merged named sites, ambiguous.**
  - `Plugin`: 52 sites (15 imports, 37 references). Each has the Vite
    declaration and both augmentations.
  - `UserConfig`: 8 sites (3 imports, 5 references). Each has the Vite
    declaration and both augmentations.
  - `ResolvedConfig`: 14 sites (5 imports, 9 references). Each has the
    Vite declaration and the Vitest augmentation.

## Reconciliation with the scratch diagnostic

The manager's scratch diagnostic paired a retained C-82 source-only graph
with a scratch installed run. This production pair ran both modes fresh
from one candidate build. On this build, every figure in that diagnostic
reproduces: link and Level 2 totals, transitions, changed-identity
groups, withdrawal units, and the 126 module and 74 merged Vite groups.

That match is a result of this run, not an assumption carried over from
the earlier build. The 205 subpath, 264 same-unit, 46 different-unit and
1 checkout retargets are stored-identity groups. So are the 105 non-Vite
withdrawals. None of these has had declaration-level review here.

## Reproduce

Run these on the pinned dev server from the candidate tree. Use separate
scratch folders, and write `$PIN` as a one-entry manifest holding the
Nitro entry from `sweep/repos-120.json`.

```sh
unset NODE_OPTIONS
npm ci --ignore-scripts && npm run build && npm run format:check
node --import ./test/isolated-config.mjs --test --test-concurrency=4 scripts/sweep/*.test.mjs test/sweep-*.test.mjs
node scripts/sweep/run.mjs --local-build "$PWD" --manifest "$PIN" --scratch "$SOURCE"
node scripts/sweep/run.mjs --local-build "$PWD" --manifest "$PIN" --scratch "$INSTALLED" --installed
node scripts/sweep/coverage-export.mjs --refresh --results "$SOURCE"/results-*.json --scratch "$SOURCE" --output source-export.json
node scripts/sweep/coverage-export.mjs --refresh --results "$INSTALLED"/results-*.json --scratch "$INSTALLED" --output installed-export.json
python3 -I evidence/c-106/production-target-audit.py "$SOURCE_CHECKOUT/.pymtheg/rebuildable/graph.sqlite" "$INSTALLED_CHECKOUT/.pymtheg/rebuildable/graph.sqlite"
node evidence/c-106/production-vite-check.mjs "$SOURCE_CHECKOUT" "$INSTALLED_CHECKOUT" "$PWD"
```

Each checkout is `<scratch>/<attempt>/checkout`. The `attempt` path is
recorded in that run's results file.
