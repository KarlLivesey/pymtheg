# C-70 Go extraction evidence

The comparison uses the SeaweedFS commit
`bf14326c3cba7d3bbd87e7cb55da38da10122955` from the expanded coverage manifest,
baseline `33c88ae8a8991799bc1ea933880c006e28b448f5`, and the C-70 implementation
`f655c6a37d5bbcb1762b617072111025325af1df`. The pinned dev server ran Node
24.21.0 and Go 1.27.4.

## Direct parse

| Checked-in file | String operands | Baseline 500-level diagnostic | Fixed parse symbols | Fixed parse links |
| --- | ---: | --- | ---: | ---: |
| `weed/pb/filer_pb/filer.pb.go` | 754 | Line 7472, column 34 | 1,839 | 5,701 |
| `weed/pb/master_pb/master.pb.go` | 518 | Line 5235, column 35 | 1,294 | 4,067 |
| `weed/pb/volume_server_pb/volume_server.pb.go` | 636 | Line 7348, column 42 | 1,833 | 5,964 |

Go's standard parser confirmed that each descriptor has a flat left spine
of string literals joined by `+`. All three fixed parses were clean. The
direct extraction counts precede package and relationship analysis.

## Regression and stored results

The test fixture uses 700 appended string literals, with escapes, a block
comment and raw literals. A second expression uses the flat tail after two
calls. The extraction assertions check the order and owner of both calls.
The project graph checks the local parameter binding, the package-level
second call and a caller in another file. The negative cases use 600 layers
of left or right grouping followed by the same flat tail. Both still fail
as whole files with the 500-level diagnostic.

Go 1.27.4 compiled the positive source and each negative form. On version 35,
the positive regression failed at the expected clean parse assertion and the
negative regression passed. Both pass on version 36. On a single fixture
store, version 35 recorded one cached parse failure. Version 36 indexed the
unchanged inputs, cleared the failure row and stored 12 links instead of five.

The pinned dev server passed `npm run build`, `npm run format:check`, and all
277 Go graph tests in `test/graph-go*.test.mjs`, including the real offline
toolchain tests.

## Full pin

| Mode | Go links before | Go links after | Level 2 before | Level 2 after |
| --- | ---: | ---: | ---: | ---: |
| Source only | 847,936 | 863,990 | 761,854 (89.85%) | 823,360 (95.30%) |
| Offline Go | 847,936 | 863,990 | 762,143 (89.88%) | 823,649 (95.33%) |

[Stored graph audit](seaweedfs.json)

Both fixed indexes recovered all three failed files and added 16,054 Go
links. Of the 47,933 existing `invalid-code` links, 45,290 now target a
checkout symbol, 2,534 target a library symbol or module, and 109 are
unresolved with the failed-file cause cleared. In each mode, the new
generated files host 16,047 added links. Six additional `implements` links
and one package membership link are hosted in other files.

All existing definite checkout declaration and library target identities
were preserved. The recovered master and volume server files are now the
first clean files in their respective packages. Their package symbols keep
their directory and name while changing host files, affecting 555 incoming
links and five outgoing file membership links.

Three checked-in examples now resolve from an `invalid-code` site to the
generated declaration.

| Consumer | Link | Generated declaration |
| --- | --- | --- |
| `test/fuse_dlm/stage_without_dlm_test.go:137` | `resp.Entry` | `LookupDirectoryEntryResponse.Entry` at `filer.pb.go:382` |
| `weed/server/master_grpc_server.go:55` | `master_pb.Heartbeat` | `Heartbeat` at `master.pb.go:94` |
| `test/volume_server/grpc/batch_delete_test.go:28` | `volume_server_pb.BatchDeleteRequest` | `BatchDeleteRequest` at `volume_server.pb.go:184` |

The offline route reported `used` in both runs, with 89 of 586 packages
clean, 42 upgrades, 8,392 confirmations, and zero disagreements. Its
package universe was incomplete in the server's offline module cache.
A separate offline build of the three generated packages was blocked by
missing cached dependencies. The whole-pin graph still reports one
partial JavaScript asset, `weed/admin/static/js/htmx.min.js`, in all four
runs.

## Reproduce the pin comparison

Build both Pymtheg revisions and use a fresh checkout of the manifested pin
for each cold index. Run `init --source-only` for the source-only route and
`init --trust` for the offline Go route with isolated configuration and
cache directories. Set `graph.toolchain.rust` to `false` in both cases. Capture
`graph index --root . --json` and retain each graph SQLite database in scratch.
Exit code 2 is an incomplete graph report with stored evidence.

Run `node evidence/c-70/compare.mjs BASE.sqlite FIX.sqlite` within each mode.
The audit groups Go rows by file, link kind, origin, source range, name and
owner key. It compares existing checkout declarations by path, kind,
identity and ordinal, and existing library targets by ecosystem, unit,
symbol and version. It identifies Go package symbols by directory and
package name, and package membership by directory and member filename.
It records changes to their host files. Level 2 includes the checkout
targets, named library symbols and complete library module links counted
in the expanded coverage benchmark.
