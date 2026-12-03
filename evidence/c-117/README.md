# C-117 Directory build identity covers the graph runtime inputs

## Gap

`scripts/sweep/run.mjs --local-build DIRECTORY` named a build by a SHA-256
over `package.json`, `package-lock.json`, `dist/` and `grammars/`. Go analysis
also reads two files that the package ships outside `dist/`:

- `src/graph/languages/go/toolchain/golinks.go` (`HELPER_SOURCE`, trusted Go)
- `src/graph/languages/go/stdlib/table.txt.gz` (`STDLIB_TABLE`)

In an exact Go checkpoint replay, a directory without these two files gave the
expected digest. Trusted Go then failed with ENOENT. Those invalid attempts
were kept separately and are not changed here.

Reproduction on `origin/main` `fcac426b`, using a directory with only
`package.json`, `dist/cli/main.js` and a Go grammar:

```text
$ node repro.mjs scripts/sweep/run.mjs
ACCEPTED 3c1b91518a9893e91c6088ff1f628648c0b3a0d674597f296c7f7c6910eeac32
```

The regression test recomputes the earlier digest and shows that it stays the
same when both Go files are deleted.

## Boundary

The sweep runs `init` and `graph` through `dist/cli/main.js`. Every package
file located from compiled code by `new URL("../…", import.meta.url)` was
checked:

| Package path | Read by | In the digest |
| --- | --- | --- |
| `grammars/go/tree-sitter-go.wasm`, `grammars/rust/tree-sitter-rust.wasm` | Go and Rust parsers | yes, required |
| `src/graph/languages/go/toolchain/golinks.go` | Go toolchain helper | yes, required (new) |
| `src/graph/languages/go/stdlib/table.txt.gz` | Go standard-library table | yes, required (new) |
| `package.json` | MCP graph jobs, package identity | yes, required |
| `docs/*.md`, `docs/report.schema.json` | MCP prompts, Studio | no, not graph inputs |
| `dist-web/` | Studio, doctor | no, not graph inputs |
| `tsconfig.json`, `src/cli/main.ts` (path variable) | doctor, to recognise a checkout | no, not graph inputs |

TypeScript and the `web-tree-sitter` WASM are resolved from node_modules.

`package-lock.json` is hashed when present. In a checkout it pins
node_modules. An unpacked package directory has none and is not required to.
The test scans `src/` for package-relative reads. Each read must be a digest
input or one of the listed non-graph reads, which are keyed by exact caller
and path: `mcp/server.ts` reads three docs, `studio/server.ts` and
`studio/recovery.ts` read `docs/report.schema.json`, and `studio/server.ts`
and `project/doctor.ts` read `dist-web/`. A graph module, or any new caller,
reading one of those files fails the test. The test also fails if a listed
exemption is no longer read.

## Change

- The digest starts with the scheme marker `graph-runtime-v2` and also hashes
  both Go files. No earlier directory digest can equal a new one.
- A directory, or the installed root of a local `.tgz`, missing the CLI entry,
  a grammar or a Go file fails by name before the run creates any record
  directory.
- The build root and every digested or required path are resolved to real
  paths and must stay inside the real build directory. A link to another
  checkout cannot supply the Go files. Links inside the build, and a link to
  the build directory itself, are followed and give the same digest. A
  directory that links back to one containing it fails rather than looping.
- Directory provenance records `"digestScheme": "graph-runtime-v2"`. Tarball
  provenance is unchanged, because its digest is the hash of the file.
- Record directories stay keyed by the digest, so a run never reuses records
  kept under an earlier digest. Earlier results keep their narrower meaning.
  The default-heap scoring rules are unchanged.
- Other callers: `evidence/c-113/effect-overlap.mjs` keeps its own read-only
  copy of the earlier digest to identify its retained C-99 build, so it is
  unaffected. `evidence/c-20/reindex.mjs` calls `localBuild`, so a new replay
  records the new scheme.

## Checks

These checks ran on the pinned dev server (Node v24.21.0) on an owned mirror
of commit `f4f5dda0`, after `npm run build:core`:

```text
scripts/sweep/*.test.mjs test/sweep*.test.mjs (9 files)
ℹ tests 84  ℹ pass 84  ℹ fail 0

checkout after build:core
ACCEPTED {"package":"pymtheg@0.1.0","source":"local build","sha256":"7ff5d7f2…9421","digestScheme":"graph-runtime-v2"}

replay-shaped directory: package.json, package-lock.json, dist, grammars, node_modules
REJECTED Build directory lacks graph runtime inputs: src/graph/languages/go/toolchain/golinks.go,
  src/graph/languages/go/stdlib/table.txt.gz. Use a checkout after npm run build:core, an installed
  package or a packed .tgz
run.mjs --local-build with that directory: exit 1, no scratch or records created

same directory with both Go files copied in
ACCEPTED … "sha256":"7ff5d7f2…9421" (equal to the checkout: identity is by content)

same directory without table.txt.gz: run.mjs exit 1, names the table, no records

npm pack --ignore-scripts output contains golinks.go, table.txt.gz, both grammar
WASM files and dist/cli/main.js; --local-build with the .tgz (offline install
from a warmed scratch cache)
ACCEPTED {"package":"pymtheg@0.1.0","source":"local tarball","sha256":"d774e03e…93ce"}
```
