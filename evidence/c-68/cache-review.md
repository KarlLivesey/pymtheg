# Rust cache and warm sweep follow-up

Review of PR #87 at `33c88ae8` reproduced a cache-key collision after a
branch changed inside Cargo's offline Git cache. It also reproduced a
resumed sweep where the warm command reported `stale`, but the exporter
scored the graph as toolchain-backed using the cold record.

The key now includes the contents of Cargo's cached Git refs and the
size and presence checks used for their reads. A second check of Cargo
cache state before publication rejects a fresh run whose inputs changed.
Both the lexical and real run directory are excluded from build-script
input records, so extracting a dependency under a symlinked cache root
does not create a dependency on the temporary run.

The sweep exporter reads the route state from the same warm CLI response
that it checks against the SQLite counts. It records an absent route
explicitly and includes the mode in the export cache key. The fixture
uses an older receipt with a cold `used` state and both a stale and an
absent warm response.

On the pinned dev server, the core build passed, all 38 sweep tests passed,
and all eight selected Rust tests passed. The Rust fixtures cover changes
to a cached Git ref both before and during an index, reuse for registry
extractions and checkout-root workspace membership, and the source-first
refresh transitions.
