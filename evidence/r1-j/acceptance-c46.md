# Clean-machine acceptance after C-46

The complete gate passed against main `8acd147ef73ae1fb7fff47010afcdf4f270d1e00`.
It built and packed the project, installed the tarball in fresh
containers, and cut their network access before the product checks.

All nine scenarios ran: Node only, Node with Git, Node with Go and Rust,
global and local installs, Node 24.0.0, 25 and 26, and the restic checkout.
The harness recorded 466 passes, 23 expected failures and 11 observations.
The tarball contained 947 files and was 2.30 MiB packed. This run exercised
the default source-only graph for Go, Rust and TypeScript and the trusted
Go fixture's optional toolchain route.

The backend integration suite also passed on the same source revision
with 97 tests and zero failures or skips.
