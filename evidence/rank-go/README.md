# Go coverage ranked by language feature

Measurement only; no `src/` change. Main `ce84f4d8`, built on the dev
server (Node 24.21.0, build digest `746aaf25…`), all 40 Go pins of
`sweep/repos-120.json`, run twice with `scripts/sweep/run.mjs --local-build .`:
source-only (the default) and `--go-toolchain` (trusted opt-in route).
All 80 attempts finished.

Level 2 is counted as the sweep export counts it (resolved, plus library
links naming unit and symbol, plus library module links), Go module links
only. The source-only figure reproduces the frozen `coverage-120`
checkpoint exactly.

| Mode | Level 2 | Candidate sets | Already full target set | L2 if those count resolved |
| --- | ---: | ---: | ---: | ---: |
| Source-only | 5,271,468 / 5,810,060 = **90.73%** | 115,270 | 111,121 | 92.64% |
| Go toolchain route | 5,314,227 / 5,809,820 = **91.47%** | 104,688 | 101,210 | 93.21% |

"Already full target set" (the brief's question): candidate-set links that
become RESOLVED under the two-state model with no new analysis. They are an
interface call whose candidate set holds exactly one interface method
(64,350 source-only), the same declaration in several build-constraint files
with no open reason (46,312), an embedded type declared per build file
(255), and 204 such sets in other buckets. Most of the other 4,149 candidate
sets are name-only guesses with an unknown receiver type, or interface calls
with more than one interface candidate. They stay unresolved.

The toolchain route was unavailable for grpc/grpc-go and
open-telemetry/opentelemetry-go. Their toolchain rows are the source-only
graph.

## How each link was bucketed

`scan.mjs` reads every finished store. Each Go link below Level 2 gets one
feature from `classify.mjs`, based on:

- the stored outcome and reasons;
- the parser's stored callee expression (`sel(call)`, `sel(val)`, …);
- the candidate shape: one declaration in several files, or an interface
  method among the candidates;
- the file's imports, its import links and the structs' `embeds` links;
- go/types' fact for the same site, taken from the toolchain-mode store
  when it has one: interface call, function value, conversion, or the
  target's package.

Buckets are ranked by count. "Cumulative L2" assumes the bucket and every
bucket above it are fixed. "In vendor/" counts the links that sit in vendored
code; 203,784 of the 538,592 source-only gaps are there.

```sh
pymtheg-dev --name rkgo -- bash -c 'npm ci && npm run build'
# detached: run.mjs --local-build . --manifest <go pins> --parallel 6 [--go-toolchain]
node evidence/rank-go/scan.mjs SRC_SCRATCH SRC_RESULTS TC_SCRATCH TC_RESULTS > scan.json
node evidence/rank-go/report.mjs scan.json evidence/rank-go/rank-go.json
```

`rank-go.json` has both modes: per-pin counts, every bucket with links,
outcomes and reasons, pins, known sets, and three sample sites.

## Ranked buckets, source-only

| # | Feature | Links | % of all | Cumulative L2 | Known sets | In vendor/ |
| ---: | --- | ---: | ---: | ---: | ---: | ---: |
| 1 | Code in vendor/: imports of other vendored packages not resolved (Go vendoring) | 82,008 | 1.41% | 92.14% | 0 | 82,008 |
| 2 | Field or method of a value whose declared type is a library type (e.g. *cobra.Command, http.Header); declaring owner not provable from the checkout | 81,905 | 1.41% | 93.55% | 0 | 321 |
| 3 | Call through an interface value (interface declared in the checkout) | 66,433 | 1.14% | 94.69% | 64,350 | 1,999 |
| 4 | Implicit interface satisfaction (type's method set matches by name and count; signatures not verified) | 63,741 | 1.10% | 95.79% | 0 | 17,025 |
| 5 | Name declared once per build-constraint alternative (GOOS/GOARCH/tag files) | 46,589 | 0.80% | 96.59% | 46,312 | 26,551 |
| 6 | Field or method of a typed local value that is not found (promotion, alias or generic type) | 39,939 | 0.69% | 97.28% | 140 | 22,168 |
| 7 | Field or method of a call result whose type is not inferred (chained call) | 39,271 | 0.68% | 97.96% | 61 | 11,875 |
| 8 | Method name on a value of unknown type, over the candidate cap | 22,563 | 0.39% | 98.35% | 0 | 5,051 |
| 9 | Name declared in more build-constraint alternatives than the candidate cap (generated per-OS/arch files) | 14,990 | 0.26% | 98.60% | 0 | 14,990 |
| 10 | Name from an imported dependency package not linked (import itself linked) | 12,925 | 0.22% | 98.83% | 0 | 0 |
| 11 | Field or method of a package-level variable (`v.M()` where v is a variable, not a package) | 10,751 | 0.19% | 99.01% | 3 | 10,596 |
| 12 | Call of a function value held in a variable or field | 9,039 | 0.16% | 99.17% | 0 | 143 |
| 13 | Other | 7,432 | 0.13% | 99.29% | 0 | 5,435 |
| 14 | Call of a function-typed parameter, result or receiver (callback) | 6,490 | 0.11% | 99.41% | 0 | 1,213 |
| 15 | Field or method promoted from a library type embedded in a checkout struct | 6,473 | 0.11% | 99.52% | 0 | 373 |
| 16 | Call through an interface value whose static type is not inferred (call result, field chain, range or multi-value) | 5,278 | 0.09% | 99.61% | 0 | 0 |
| 17 | Field or method of a later result of a multi-value call (`a, b := f()`) | 4,708 | 0.08% | 99.69% | 0 | 139 |
| 18 | Name from a package whose providing module is not proven (two required modules share the path prefix, e.g. a nested-module split) | 4,043 | 0.07% | 99.76% | 0 | 0 |
| 19 | Conversion to a parenthesised or pointer type, `(*T)(x)` | 3,866 | 0.07% | 99.83% | 0 | 2,741 |
| 20 | Unqualified type or value reference not found | 1,642 | 0.03% | 99.85% | 0 | 196 |
| 21 | Call through a value of a library interface type (e.g. io.Writer) | 1,581 | 0.03% | 99.88% | 0 | 0 |
| 22 | Method name on a value of unknown type (name-only candidate set) | 1,438 | 0.02% | 99.91% | 0 | 179 |
| 23 | Embedded type not found | 947 | 0.02% | 99.92% | 255 | 630 |
| 24 | Callee expression not modelled (index, slice, composite) | 886 | 0.02% | 99.94% | 0 | 45 |
| 25 | Call of a returned or literal function value, `f(x)()` | 857 | 0.01% | 99.95% | 0 | 0 |
| 26 | Unqualified name not found in package scope | 758 | 0.01% | 99.96% | 0 | 4 |
| 27 | Builtin function or predeclared name | 630 | 0.01% | 99.98% | 0 | 0 |
| 28 | Import path not resolved | 626 | 0.01% | 99.99% | 0 | 0 |
| 29 | Conversion or literal of a function-local type | 417 | 0.01% | 99.99% | 0 | 102 |
| 30 | Method call on a type-parameter value (through its constraint) | 183 | 0.00% | 100.00% | 0 | 0 |
| 31 | Needs code in a file that failed to parse | 149 | 0.00% | 100.00% | 0 | 0 |
| 32 | Name from an imported checkout or vendored package not found | 34 | 0.00% | 100.00% | 0 | 0 |

With the toolchain route the order is almost the same. Library members
(bucket 2) drop to 60,526 and build alternatives (bucket 5) to 36,536,
where go/types answered. Gap 1 (vendored imports) is unchanged at 82,008. The full
toolchain ranking is in `rank-go.json`.

## Top 10: samples, the generic rule, risk

1. **Vendored code importing other vendored packages** (82,008; two pins).
   - google/go-containerregistry `vendor/go.opentelemetry.io/otel/semconv/v1.39.0/attribute_group.go:844` `attribute.Key("aws.ecs.launchtype")`
   - distribution/distribution `vendor/github.com/google/s2a-go/internal/proto/v2/s2a_go_proto/s2a.pb.go:780` `protoimpl.UnsafeEnabled`
   - distribution/distribution `vendor/go.opentelemetry.io/otel/semconv/v1.24.0/trace.go:891` `attribute.KeyValue`

   *Rule:* in a vendored module (`vendor/modules.txt`), Go resolves every
   non-standard import from every package in the build, including files
   under `vendor/`, to `vendor/<path>`. Apply that to files inside `vendor/`
   as well as to main-module files. In distribution, 6,160 import links from
   `vendor/` stay unresolved, and the names through them stay unresolved
   too.

   *Risk:* low. This is Go's own lookup, and `go build` rejects a
   `vendor/` that disagrees with `go.mod`.
2. **Field or method of a value whose declared type is a library type** (81,905; 40 pins).
   - grpc/grpc-go `balancer/grpclb/grpc_lb_v1/load_balancer.pb.go:453` `ms.StoreMessageInfo(mi)`
   - cockroachdb/pebble `disk_usage_test.go:120` `td.CmdArgs[1].Key`
   - gohugoio/hugo `commands/list.go:176` `cmd.ValidArgsFunction = …`

   *Rule:* read the declarations of the imported package from the source
   the build would use: `vendor/`, or the module cache at the
   go.sum-verified version. Use the same extractor and method-set rules as
   checkout code. Name the declaring owner and symbol at Level 2, and
   withhold when that source is absent.

   *Risk:* low with the go.sum check. A wrong owner would need another
   version or build tags.
3. **Call through an interface value (interface declared in the checkout)** (66,433; 64,350 already known).
   - gohugoio/hugo `hugolib/page__meta.go:352` `fi.Meta().PathInfo`
   - open-telemetry/opentelemetry-go `semconv/v1.45.0/openshiftconv/metric.go:1525` `m.Int64UpDownCounter.Enabled(ctx)`
   - containerd/nerdctl `cmd/nerdctl/container/container_rename_windows_test.go:36` `helpers.Ensure(…)`

   *Rule:* a call on a value whose static type is an interface resolves
   definitely to that interface's method. Implementers are separate
   `implements` links. 64,350 need no new analysis, because the interface
   method is the single interface candidate.

   *Risk:* none beyond the receiver typing that already chose the
   interface.
4. **Implicit interface satisfaction not verified** (63,741 `implements`; 26k in generated otel semconv).
   - open-telemetry/opentelemetry-go `semconv/v1.40.0/goconv/metric.go:214` `type MemoryAllocations struct`
   - protocolbuffers/protobuf-go `internal/testprotos/test3/test3_hybrid/test.hybrid.pb.go:1945` `type TestAllTypes_OneofDouble struct`
   - prometheus/client_golang `prometheus/promhttp/instrument_server_test.go:495` `type nonExemplarCounter struct`

   *Rule:* compare each interface method's full signature with the type's
   method set: parameter and result types by type identity, variadic, and
   pointer or value receiver. Resolve when every type in both signatures
   resolves, and withhold otherwise. Embedded interfaces of library types
   need rule 2.

   *Risk:* low with exact type identity. Withhold for type parameters.
5. **Same declaration in several build-constraint files** (46,589; 46,312 known).
   - distribution/distribution `vendor/golang.org/x/sys/unix/zsyscall_openbsd_ppc64.go:50` `errnoErr(e1)`
   - protocolbuffers/protobuf-go `internal/testprotos/test3/test3_hybrid/test.hybrid.pb.go:2413` `file_…_rawDesc`
   - google/go-containerregistry `vendor/github.com/google/go-cmp/cmp/internal/diff/debug_enable.go:104` `func (dbg *debugger) Finish()`

   *Rule:* first keep only the alternatives that can build together with
   the referencing file, using its GOOS/GOARCH suffix and tags with the
   existing constraint solver. Then the link is RESOLVED with those targets,
   one or several. No new analysis is needed for the 46,312 already known.

   *Risk:* none for "depends on all alternatives".
6. **Field or method of a typed checkout value not found** (39,939; 22,168 in vendor/).
   - nats-io/nats-server `server/auth_callout_test.go:2431` `m.Respond(…)`
   - go-git/go-git `worktree_test.go:4367` `s.Equal(…)`: a test suite type embedding another suite
   - distribution/distribution `vendor/github.com/redis/go-redis/v9/command.go:2689` `rd.ReadString()`

   *Rule:* build the full method and field set of a named type, including
   promotion through embedded fields at any depth (checkout and library),
   with Go's shallowest-depth rule. Withhold when two fields tie at the same
   depth.

   *Risk:* low with the depth rule.
7. **Field or method of a call result** (39,271).
   - distribution/distribution `vendor/google.golang.org/api/storage/v1/storage-gen.go:11059` `c.s.client`
   - gin-gonic/gin `ginS/gins.go:92` `engine().OPTIONS(…)`: a method promoted from an embedded `RouterGroup`
   - go-git/go-git `plumbing/object/tag_test.go:34` `s.T().Cleanup(…)`

   *Rule:* type a call by its callee's declared result at the selected
   index, then select the member with rules 2 and 6.

   *Risk:* low. Withhold for type-parameter results.
8. **Method name on a value of unknown type, over the candidate cap** (22,563).
   - open-telemetry/opentelemetry-go `semconv/v1.33.0/systemconv/metric.go:2082` `m.Int64Counter.Add(…)`: an embedded library interface field
   - rclone/rclone `lib/http/serve/serve.go:91` `o.Size()`
   - distribution/distribution `vendor/github.com/envoyproxy/…/cluster.pb.validate.go:3722` `v.ValidateAll()`

   *Rule:* no rule of its own. These are what remains after receiver typing
   by rules 2, 6 and 7. Raising the cap would only grow guessed sets.

   *Risk:* high if the cap is raised; none if the receiver is typed.
9. **Over-cap build-constraint alternatives** (14,990; `golang.org/x/sys/unix` vendored in two pins).
   - distribution/distribution `vendor/golang.org/x/sys/unix/ioctl_linux.go:340` `ioctlPtr(…)`
   - google/go-containerregistry `vendor/golang.org/x/sys/unix/zsyscall_netbsd_amd64.go:585` `SYS_EXIT`
   - distribution/distribution `vendor/golang.org/x/sys/unix/zsyscall_darwin_amd64.go:1554` `Rusage`

   *Rule:* rule 5's constraint filter, applied before the cap. A
   `_netbsd_amd64` file sees only `netbsd/amd64` declarations.

   *Risk:* low; the existing constraint logic is exact.
10. **Qualified name of a dependency package whose import is linked** (12,925).
    - grpc/grpc-go `internal/xds/xdsclient/xdsresource/fractional_percent_test.go:41` `v3typepb.FractionalPercent`
    - rclone/rclone `backend/s3/s3.go:5541` `types.ObjectLockLegalHoldStatus`: 0 of 72 `types.*` references in the file link
    - grpc/grpc-go `internal/xds/httpfilter/extproc/ext_proc_ext_test.go:5184` `v3procfilterpb.ProcessingMode_SKIP`

    *Rule:* most of these are qualifiers through unaliased imports, whose
    package name is not proven from the path. Bind a qualifier that no file
    or package declaration provides to the one import that can supply it:
    the last path element without its `/vN` or `.vN` suffix, or the only
    import whose name is still unproven. Then name unit and symbol.

    *Risk:* low. Withhold when two imports could supply the qualifier.

Further down: package-level variable members (`Key.String(val)`, 10,751,
mostly vendored otel), function values in variables (9,039), callback
parameters (6,490), and members promoted from an embedded library type
(6,473). Below that, multi-value results, conversions and returned
functions are each under 0.1%.

## Hard-coded names in `src/graph/languages/go/`

There is no special case for a named third-party library, package,
framework or project. The literals and lists below are Go language or
toolchain facts:

| Place | What it does | Needed? |
| --- | --- | --- |
| `gomod-imports.ts:272` `STD_ROOTS` | Hand list of the Go 1.27 standard library's first path elements. It keeps a GOPATH-style `import "a"` out of std. | Language fact. It could be derived from the generated `stdlib/table.txt.gz`, so the list has no hand copy. Optional. |
| `gomod-imports.ts:350`, `constraints.ts:89,124,202` | `import "C"` is cgo, not a package. | Language rule; keep. |
| `model.ts:157,178,209` `KNOWN_GOOS`/`KNOWN_GOARCH`/`PORT_GOOS` | go/build's port lists for file-name and tag constraints. | Toolchain fact; keep, or read them from `go tool dist list` when the route is on. |
| `model.ts` `BUILTIN_FUNCTIONS`, `extract-describe.ts:94` `append` | Universe-scope builtins. | Language fact; keep. |
| `resolve-library.ts:52` | The `testdata/src/<path>` GOPATH layout used by analysis test harnesses is checkout code. | A Go tooling convention, not a project rule. Keep, or withhold. |
| `resolve-index.ts:84`, `incremental.ts:124` | The `vendor/` directory layout. | Language rule; keep. |
| `resolve-build.ts:63` (pebble), `gomod.ts:88` (gopls), `resolve-library.ts:42` (golang/tools) | Comments naming the project where a case was seen. | No behaviour; the names could be dropped from the comments. |

Outside the language module, `scripts/sweep/coverage-rules.mjs:16`
(`standardGoResults`) names standard-library functions such as
`context.WithCancel`. It is sweep scoring only.

## Per pin

| Pin | Links | Source-only L2 | Toolchain L2 |
| --- | ---: | ---: | ---: |
| blevesearch/bleve | 74,442 | 92.73% | 92.73% |
| charmbracelet/bubbletea | 12,533 | 90.86% | 92.26% |
| cilium/ebpf | 50,239 | 95.62% | 98.49% |
| cli/cli | 208,993 | 94.34% | 97.73% |
| cockroachdb/pebble | 200,940 | 94.52% | 96.99% |
| containerd/nerdctl | 89,637 | 78.68% | 78.69% |
| distribution/distribution | 905,747 | 80.55% | 81.07% |
| duckdb/duckdb-go | 24,930 | 97.29% | 97.29% |
| etcd-io/bbolt | 16,898 | 96.37% | 97.89% |
| evanw/esbuild | 98,034 | 99.31% | 99.40% |
| gin-gonic/gin | 21,081 | 95.95% | 98.44% |
| go-chi/chi | 9,539 | 96.86% | 97.05% |
| go-git/go-git | 138,574 | 88.40% | 88.81% |
| go-task/task | 18,346 | 95.66% | 99.01% |
| gofiber/fiber | 143,673 | 89.69% | 95.10% |
| gohugoio/hugo | 139,611 | 90.25% | 90.29% |
| golang-migrate/migrate | 14,932 | 95.29% | 95.47% |
| golang/tools | 250,367 | 96.58% | 97.04% |
| google/go-containerregistry | 321,388 | 88.59% | 89.05% |
| grpc/grpc-go | 241,436 | 88.89% | 88.89% (unavailable) |
| hashicorp/raft | 15,072 | 92.56% | 92.56% |
| hypermodeinc/badger | 30,463 | 97.05% | 97.05% |
| junegunn/fzf | 25,947 | 96.51% | 97.80% |
| kubernetes/klog | 8,092 | 95.77% | 95.77% |
| labstack/echo | 31,880 | 97.68% | 98.05% |
| mattn/go-sqlite3 | 9,650 | 87.85% | 87.97% |
| nats-io/nats-server | 387,994 | 91.57% | 91.59% |
| open-telemetry/opentelemetry-go | 605,325 | 91.13% | 91.13% (unavailable) |
| pocketbase/pocketbase | 70,629 | 95.09% | 97.50% |
| prometheus/client_golang | 29,205 | 92.32% | 92.42% |
| protocolbuffers/protobuf-go | 217,087 | 89.33% | 92.63% |
| rclone/rclone | 288,015 | 95.30% | 95.32% |
| restic/restic | 64,165 | 94.29% | 96.67% |
| samber/lo | 28,881 | 88.19% | 88.34% |
| seaweedfs/seaweedfs | 863,990 | 95.30% | 95.33% |
| spf13/cobra | 8,886 | 94.50% | 99.01% |
| stretchr/testify | 19,868 | 94.57% | 95.33% |
| syncthing/syncthing | 92,277 | 94.39% | 94.45% |
| uber-go/zap | 16,393 | 94.11% | 94.24% |
| wagoodman/dive | 14,901 | 93.07% | 93.07% |

