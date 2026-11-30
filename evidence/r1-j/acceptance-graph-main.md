# Clean-machine acceptance for the merged graph implementation

The clean-machine gate and backend integration suite passed on main
`19e9dad1ca8db520803769545e0409b2cfcf37ed` on 30 November 2026.

The gate built and packed the project, installed the tarball in fresh
containers, and disconnected their network access before the product
checks. The tarball contained 965 files and was 2.46 MiB packed.
All nine scenarios ran, covering Node only, Node with Git, Node with Go
and Rust, global and local installs, Node 24.0.0, 25 and 26, and the
pinned restic checkout. The report recorded 466 passes, 23 expected
failures and 11 observations, with zero unexpected failures or known gaps.

The Go, Rust and TypeScript source-only checks produced the same nine
graph results with and without Go and Rust installed. In a separately
trusted Go checkout the real helper upgraded one link, and disabling the
route restored the source-only answer. The restic index stored 559 files,
8,070 symbols and 63,836 links, with zero failed files.

`npm run test:backend` passed all 97 tests on the same revision, with
zero failures or skips. The integrated preview `78133d6c` passed
repository formatting and all 3,929 unit tests, also with zero failures
or skips. Its production source, tests, scripts, web assets, grammars and
package build inputs match the merged revision. The unit coverage
includes real rust-analyzer source-first refresh checks.
[TypeScript integration evidence](../c-38/integration.md) ·
[Rust source-first evidence](../c-43/source-first.md)
