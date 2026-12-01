# C-77 · Verified Rust local references

The replay compares the C-75 head `9684d2a7d6519802b8b20287cf95a6054511cefa`
with C-77 on the ripgrep pin `178cc027e283fd965cb72d0a7395b219eada170c`.
Both warm indexes use the same checkout, captured sites and host configuration.
Each build starts with an empty graph database using the same project ID.
The second build reuses the first build's verified raw SCIP index. The replay
reconciles the stored answer changes with the join's per-site outcomes and
checks that every previously definite parsed link keeps its resolution,
target ID and library key. The denominator is the parsed Rust links.
Syntax capture, symbol identities and link identities are held constant
across the comparison.

| Warm replay on default-feature x86-64 Linux | Before | After |
| --- | ---: | ---: |
| Parsed Rust links | 38,546 | 38,546 |
| Level 2 | 35,462 | 35,895 |

All 35,462 previously definite rows kept their targets. The 433 upgrades
name local value bindings, with 304 labelled `none-seen` and 129 labelled
`seen`. The route also confirmed 3,116 existing local-binding answers and
512 existing type-parameter answers. Both heads moved the same 16 ordinary
library answers between the first and warm index. These sites received no
C-77 offer, and they agreed in the warm comparison. The fixture separately
checks warm stability for local offers that shadow an import.

| Local identities withheld in the warm replay | Count |
| --- | ---: |
| Link outside the value and type kinds | 283 |
| Missing capture in the matching namespace | 257 |
| Missing or non-unique definition | 3 |
| Passed the join and withheld for opaque expansion | 15 |
| Total observed local identities withheld | 558 |

The withheld count starts at sites where the strict name-site join found a
SCIP local identity. It includes already definite source-only rows. The
shared SCIP digest was
`44cae7d3ddd95f03c50c16b68ff6103b451fd7c535598e2c4553f4d0adea891c`.

The pinned-server core build, two C-77 tests, three C-75 tests, and six
existing Rust route regressions passed. The C-77 join test changes the
definition of a shadowed name to the other binding in the same owner. It
also tests a correct generic type and const parameter, mismatched namespace,
missing anchor or owner, duplicate document or definition, a definition in
another document, and a local call. The command test verifies an actual
opaque attribute gate, new local answers at distinct spans, warm cache reuse,
source-first invalidation on edit, explicit refresh and route-off restoration.

## Decoder review

The protobuf regression supplies two definitions for the same local ID.
One has a valid range and the other has only two coordinates. Before the
fix, decoding discarded the second definition and the join accepted the
reference. The corrected decoder keeps the malformed definition's identity
and role for duplicate detection. The join withholds the local reference
and still accepts the valid nonlocal reference in the same document.
The pinned core build and all 13 targeted tests passed.

The corrected head reproduced the table and all outcome counts against
main at `35c8a2b2873e415a788c977e4723095b29da44b4`, including the 433
upgrades, 558 withholds, zero changed definite targets and the same 16
pre-existing first-to-warm target changes. Both builds in the rerun shared
verified SCIP digest
`13135091e1cc41a63ed185b67987e9dbc835e0dd686ca6e2a3d50af7f3f5d960`.

## Reproduce

On the pinned server, save the compiled C-75 baseline to a staging directory
with `dist`, `grammars`, `package.json` and access to its installed
`node_modules`. Build C-77 with `npm run build:core`. In separate writable
scratch, extract the ripgrep pin and populate an isolated `CARGO_HOME` with
`cargo fetch --locked` using the server's pinned toolchain. Run the replay
offline from the C-77 checkout. The script queries the verified SCIP bytes in
the cache it creates for this run.

```sh
node --test test/graph-rust-local-toolchain.test.mjs
CARGO_NET_OFFLINE=true node evidence/c-77/replay.mjs "$CHECKOUT" "$BASELINE"
```

To report a different baseline, pass its commit as the third argument and
use a build of that commit in `BASELINE`.
