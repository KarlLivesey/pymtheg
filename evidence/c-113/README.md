# C-113 pnpm installation isolation in installed sweeps

One installation in the installed sweep must not change the files that
another checkout has installed. With the shared pnpm content store, a
second installation hard-linked the same store files into its checkout.
That changed the first checkout's `ctime` and link counts and could leave
its warm index with stale declaration contexts (the C-99 Effect warm run).
The background is the coverage evidence note "pnpm installation metadata
and warm reuse" (`evidence/coverage-120/pnpm-install-isolation.md` on the
coverage evidence branch).

## Change

`scripts/sweep/install.mjs`, pnpm only:

- pnpm before 12 (the 8.15.9 and 10.15.1 lockfile defaults and any declared
  version) keeps the shared store and adds `--package-import-method=copy`.
- pnpm 12, as the native 12.0.0 CLI and through Corepack, gets its own store
  for each installation directory:
  `install-cache/pnpm-checkout-stores/<first 32 hex digits of the SHA-256 of
  the directory's real path>`. A repeated install in the same checkout reuses
  that store. A configured independent root is a separate installation and
  gets a separate store.

Every other argument and setting is unchanged. This includes the frozen
lockfile, disabled scripts and pnpmfile, the legacy pnpm configuration, the
`npm_config_production` setting, and the npm, Yarn, Bun and Nub routes. Git
dependency refusals and the `missingPackages` workspace and manifest check
are also unchanged.

## Two-install metadata control

[`two-install-control.mjs`](two-install-control.mjs) runs each pnpm route
through the installer module given to it, the way `run.mjs` does: version
probe, install and `missingPackages`. Each route installs two fresh
checkouts one after the other. They use the same frozen lockfile, one local
tarball dependency and one shared sweep scratch folder. Before and after the
second install, the script measures every installed file of the first
checkout: device, inode, nanosecond `ctime` and `mtime`, link count and
SHA-256. A route counts as isolated only when nothing changed, the two
checkouts share no inode, both installs report zero missing packages, and
both observed versions match the expected version.

Both receipts ran on the dev server with Node v24.21.0. The base receipt uses
main's `install.mjs` (SHA-256 `918bfa5d…`). The branch receipt uses the file
at `a00b9c09` (`5cb6a885…`), before the review corrected its comment.

| Route | Base: shared inode, first link count, `ctime` | Base isolated | Branch: store, first link count | Branch isolated |
| --- | --- | --- | --- | --- |
| pnpm 8.15.9 (lockfile 6 default) | yes, 2 → 3, changed | no | shared, copy, 1 → 1 | yes |
| pnpm 10.15.1 (lockfile 9 default) | yes, 2 → 3, changed | no | shared, copy, 1 → 1 | yes |
| pnpm 11.20.0 (declared) | yes, 2 → 3, changed | no | shared, copy, 1 → 1 | yes |
| pnpm 12.0.0 native | yes, 2 → 3, changed | no | separate, 2 → 2 | yes |
| pnpm 12.25.1 through Corepack | yes, 2 → 3, changed | no | separate, 2 → 2 | yes |

All three installed files had identical bytes in both checkouts on every
route. The first file's `mtime` never changed. Receipts:
[base](control-base.json) and [branch](control-branch.json).

The branch receipt also checks native 12.0.0 against the shared store with
each copy spelling:

- `--package-import-method=copy`: the first install exits 2 with
  `error: unexpected argument '--package-import-method' found`.
- `npm_config_package_import_method=copy` in the environment: shared inode,
  link count 2 → 3, `ctime` changed.
- `package-import-method=copy` in a project `.npmrc`: shared inode, link
  count 2 → 3, `ctime` changed.

The shared-store control for Corepack pnpm 12.25.1 accepted
`--package-import-method=copy` and copied the packages. Both installs
exited 0. They used distinct inodes and preserved the first checkout's
`ctime` and link count of 1. With the default import method, they
shared the inode, the link count increased from 2 to 3, and `ctime`
changed. Package bytes matched in both cases. The sweep uses separate
stores on both pnpm 12 routes.
[Corepack shared-store control](corepack-copy-control.json)

On the pinned dev server, regenerate the two Corepack rows from the
standard receipt shape with the committed harness.

```sh
node evidence/c-113/two-install-control.mjs \
  --installer scripts/sweep/install.mjs --label corepack-copy-review \
  --output "$PYM_SCRATCH/c113-spellings.json" --spellings
jq '.routes |= map(select(.name | startswith("pnpm-12.25.1-corepack-shared-")))' \
  "$PYM_SCRATCH/c113-spellings.json" > "$PYM_SCRATCH/corepack-copy-control.json"
```

Each measured install records its arguments, exit code, observed
version and missing-package check. Timestamps and disk counts come
from that run.

## Installer tests

[`test/sweep-install-pnpm-store.test.mjs`](../../test/sweep-install-pnpm-store.test.mjs)
covers four things:

- Both pnpm 12 routes use separate stores, including after a repeated install,
  through a symlinked path, and for a nested root.
- The four pnpm routes before 12 use their exact argument lists.
- The npm, Yarn 1, Yarn Berry, Bun and Nub arguments are unchanged.
- Git dependency and missing-lockfile refusals are unchanged on both pnpm
  routes.

The pnpm 12 assertion in `scripts/sweep/run.test.mjs` now expects the
checkout's own store.

On main's `install.mjs`, the six isolation tests fail and the preservation
test passes. On the branch, all seven pass.

## Effect overlap replay

[`effect-overlap.mjs`](effect-overlap.mjs) used the retained C-99 frozen
build. It checks that build's sweep digest
`74ca839f1588696924bb510f3f66bd33babfbabf2a40bae8f853beb823c4e381` before
running and does not change the build. The replay made two fresh checkouts
of Effect `4d6ba15caf0df09d5b8c4f23e5b745f80e94baa4` and installed them with
this branch's installer. Both installs used pnpm 11.20.0, copy mode and one
shared store, and reported zero missing packages. The receipt records
the installer from `a00b9c09` (`5cb6a885…`).

The first checkout was indexed at the default heap, with network access
removed as in the sweep. The second installation started when the cold
index printed `graph analyze typescript: 0/2395`. That installation finished
before the cold index exited.
[Receipt](effect-overlap.json)

| Index | Exit | Status | Files | Analyzed | Unchanged | Stale | Failed | Partial | Links |
| --- | ---: | --- | ---: | ---: | ---: | ---: | ---: | ---: | ---: |
| Cold | 0 | ok, complete | 2,395 | 2,395 | 0 | 0 | 0 | 0 | 752,240 |
| Warm | 0 | ok, complete | 2,395 | 0 | 2,395 | 0 | 0 | 0 | 752,240 |

The overlapping install changed none of the first checkout's 71,919
installed files. The check covered inode, `ctime`, `mtime` and link count.
The eight declaration paths from the original C-99 stale warning kept their
inode, `ctime`, `mtime` and bytes, and each had link count 1. Neither
checkout shared an inode with the other.

This diagnostic does not produce a coverage score.

## Cache and disk observations

These are observations, not acceptance criteria. Values come from
`du --count-links`, so a hard-linked file is counted at each path.

- With copy mode, each checkout has its own copy of every package file. In
  the Effect replay, the first checkout's `node_modules` used about 2.35 GiB,
  and the shared store used another 2.26 GiB. The second checkout's install
  took 24.6 s and used the store that the first install had populated.
- On pnpm 12, a separate store per checkout means each pin downloads and
  stores its packages again. In the small control, the installer cache grew
  from 122,420 KiB to 123,480 KiB. Most of that cache is the native CLI.
- The pnpm 12 checkout stores stay in sweep scratch and are removed with it.

## Failed or incomplete attempts

- The dev server's usual address did not respond. All server work used the
  existing alternate route to the same server.
- The first `npm run format:check` failed on the new test file's layout. The
  file was formatted with the pinned Prettier, and the check was run again.
  The final checks are listed in the pull request.
