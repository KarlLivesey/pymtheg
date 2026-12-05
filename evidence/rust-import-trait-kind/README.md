# Import trait risk settled by the type namespace

A method or associated call is withheld when an import in scope "could be a
trait" (`traitRisk.other`). On helix, most of those imports were checkout
imports such as `use crate::job::Callback` or `use helix_view::Align`. They
resolve to a checkout type, but stay incomplete in the value or macro
namespace because the module expands a macro.

A trait is a type, so only an import's type namespace can bring one into
scope. When that lookup is complete, the import adds no unknown trait.
Re-indexing helix, `other` was set at an import 126,530 times before and
47,400 after. Most of the rest are library imports whose crate source is
not in the server's crate cache.

Reproducer: the test row in `graph-rust-dispatch.test.mjs`. It calls
`Cfg::default()` beside `use util::Thing`, where `util` expands `generate!()`.
Main withholds the call; this branch links `Default::default`.

Corpus: the 19 Rust pins, main `8cb21f9c` against this branch, with every
Rust link compared. +1,870 links, 0 lost, 0 changed target. Rust Level 2
goes from 48.94% to 49.06%. By former reason the gains are
receiver-type-unverified 1,474, later-probe-step 301, trait-dispatch 50 and
inherent-applicability-unverified 44. 30 sampled sites (seed `rik-1`) are
all right: std methods on proved receivers (`Option::is_none`,
`Iterator::count`, `Path::join`) and checkout methods (`TempDir::path`,
`Database::keyspace_exists`, `GlobBuilder::backslash_escape`).
