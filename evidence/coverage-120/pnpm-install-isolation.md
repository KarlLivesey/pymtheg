# pnpm installation metadata and warm reuse

The initial C-99 installed Effect run exhausted the default heap on its
warm index. Its cold pass had zero failed and zero partial files, but
reported eight stale declaration contexts. Those paths had been probed
for existence, so the index had no content digest to compare after the
metadata changed. The isolated retry completed cold and warm.
[C-99 checkpoint](typescript-c99-checkpoint.json)

## Reproduction on the pinned dev server

Node was v24.21.0. Each test installed into two fresh directories with
a frozen lockfile and scripts disabled. The exact Effect and native
pnpm tests also disabled package-manager hooks. Before and after the
second install, the control measured the first checkout's device and
inode, nanosecond timestamps, hard-link count and SHA-256.

| pnpm | Input and setting | Shared inode | First `ctime` changed | First link count | Same bytes |
| --- | --- | --- | --- | --- | --- |
| 11.20.0 | Local tarball, shared store, default | yes | yes | 2 → 3 | yes |
| 11.20.0 | Local tarball, shared store, `--package-import-method=copy` | no | no | 1 → 1 | yes |
| 12.0.0 native | Local tarball, shared store, default | yes | yes | 2 → 3 | yes |
| 12.0.0 native | Local tarball, shared store, `npm_config_package_import_method=copy` | yes | yes | 2 → 3 | yes |
| 12.0.0 native | Local tarball, shared store, project `.npmrc` with `package-import-method=copy` | yes | yes | 2 → 3 | yes |
| 12.0.0 native | Local tarball, separate stores, default | no | no | 2 → 2 | yes |

The native 12.0.0 CLI rejects `--package-import-method=copy` with exit 2.
Both native configuration spellings above still created hard links. The
first file's `mtime` stayed the same in every completed control. The
separate-store control passed a distinct `--store-dir` per checkout.

## Exact Effect declaration paths

On Effect `4d6ba15caf0df09d5b8c4f23e5b745f80e94baa4`, two fresh exports
of the pinned tree used the sweep installer's pnpm 11.20.0 command and
shared a store within each control. All four installations passed the
sweep's `missingPackages` check with zero missing entries.

For all eight paths from the original cold warning, the default import
method shared the installed inode and changed the first file's `ctime`.
With `--package-import-method=copy`, the inodes were distinct across the
two installations and the first file's `ctime` stayed the same. Each
path's hash matched in both installations and both modes. The second
installation did not change the first file's `mtime` in either mode.
With copies, link count remained 1 for all eight.

| Declaration path | Default link count | SHA-256 |
| --- | --- | --- |
| `ai-docs/node_modules/hono/dist/types/index.d.ts` | 2 → 3 | `f90763ada239fb1ecb406ba75848a5fa24efb9ae3ff59857c0975a2eb88536cc` |
| `node_modules/@types/node/index.d.ts` | 2 → 3 | `c46f111af647c4134ae869653130610d62da321f90ebf19e186a3ea4bed79350` |
| `packages/atom/react/node_modules/@types/react/index.d.ts` | 2 → 3 | `045c1b395851aa71ef76393398466330fe1eeebc113c8085eefc6d84abea3a88` |
| `packages/atom/react/node_modules/@types/react/jsx-runtime.d.ts` | 3 → 5 | `b838d4c72740eb0afd284bf7575b74c624b105eff2e8c7b4aeead57e7ac320ff` |
| `packages/atom/vue/node_modules/vue/dist/vue.d.mts` | 3 → 5 | `c0191592be8eb7906f99ac4b8798d80a585b94001ea1a5f50d6ce5b0d13a5c62` |
| `packages/effect/node_modules/@types/node/index.d.ts` | 2 → 3 | `c46f111af647c4134ae869653130610d62da321f90ebf19e186a3ea4bed79350` |
| `packages/platform/node-shared/node_modules/@types/ws/index.d.mts` | 2 → 3 | `41b2a25018200d1deef82999c2f44a23bd4b8618aa788fff90292ce25366fa68` |
| `packages/platform/node/node_modules/undici/index.d.ts` | 4 → 7 | `b3fb72492a07a76f7bfa29ecadd029eea081df11512e4dfe6f930a5a9cb1fb75` |

## Graph replay with an overlapping installation

The exact Effect pin was installed into two fresh checkouts using the
same store and copy mode. The second install started at the first
checker's cold TypeScript analysis marker and finished before the cold
index exited. The CLI and graph implementation were the frozen C-99
build `74ca839f1588696924bb510f3f66bd33babfbabf2a40bae8f853beb823c4e381`.
Both indexes exited 0 with zero failed, partial or stale files. The cold
index analyzed all 2,395 files, and the warm index reused all 2,395
without reanalysis. This diagnostic is separate from the 40-pin score.
The saved graph matches the isolated C-99 retry on all 752,240 links,
2,681 checkout candidates, 90,865 library targets and 2,395 captured
file hashes after normalization of project-specific IDs.

Additional frozen local-tarball controls ran pnpm 8.15.9, 9.6.0, 10.15.1
and 11.28.11 with the copy flag, and 12.25.1 with separate stores. Each
gave distinct installed inodes, stable first `ctime` and identical bytes.
The first link count stayed at 1 for copy installs and 2 for separate-store
12.25.1 installs.
