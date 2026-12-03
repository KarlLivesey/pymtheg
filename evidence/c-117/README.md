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
  checkout cannot supply the Go files. Confined data links and aliases of the
  build directory give the same digest. A directory that links back to an
  ancestor fails. Links at or below `dist/` also fail. Otherwise Node can
  relocate a compiled module and read different package-relative inputs.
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

## Review fixes

An independent review of `bcfe7560` found two gaps. These checks ran on the
pinned dev server (Node v24.21.0) on an owned mirror of `b60ea7d5` after
`npm run build:core`. The controls use `bcfe7560`'s `run.mjs` and
`run.test.mjs` in a scratch copy, and each mutation runs in its own copy.

```text
scripts/sweep/*.test.mjs test/sweep*.test.mjs: ℹ tests 87  ℹ pass 87  ℹ fail 0
checkout after build:core: ACCEPTED, sha256 7ff5d7f2…9421 (unchanged; no links in dist/ or grammars/)

build whose src links to another complete checkout
  bcfe7560  ACCEPTED graph-runtime-v2
  b60ea7d5  REJECTED Build path src/graph/languages/go/toolchain/golinks.go links outside the build directory

src/graph/report-probe.ts reading ../../docs/report.schema.json
  bcfe7560  guard passes (the docs exemption applied to any caller outside src/graph/)
  b60ea7d5  guard fails: [ 'graph/report-probe.ts -> docs/report.schema.json' ]

table.txt.gz dropped from the digest inputs, required-file check kept
  bcfe7560  caught only by the source scan in the same test; the cumulative
            change loop had already changed golinks.go, so it could not tell
  b60ea7d5  the digest test alone fails: "…table.txt.gz bytes are part of the identity"

confinement check disabled
  b60ea7d5  the links test fails: "Missing expected rejection."
```

The links test also covers these cases:

- Accepted: a build reached through a link to its directory, and a `src`
  link to a directory inside the build. Both give the plain digest.
- Rejected: `src`, `src/graph` or the table file linked to another checkout,
  a `grammars/` link outside the build, a `dist/` directory that links back to
  an ancestor, and a tarball's installed root whose `src` links outside it.

## Compiled module locations

The relocation fixture loads a compiled module through a symlink in
`dist/cli/`. Node resolves the module's relative read against its physical
location and returns an alternate table outside the declared digest inputs.
The new test fails against `82100d0a`, which accepts that build. The corrected
directory and cached-tarball checks reject links at or below `dist/`. The
existing controls still accept a build-root alias and a confined data link.
All five C-117 tests passed on Node 24.21.0 at its default heap.

