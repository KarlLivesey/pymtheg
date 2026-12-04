# Cargo provenance and guards for `defmt::Format`

The sampled Embassy scope reads include `#[cfg_attr(feature = "defmt",
derive(defmt::Format))]` on the exact pin. Its manifest enables the optional
registry dependency through an explicit feature edge. The parser recorded
the predicate in the link. The interned source context omitted it, so full
analysis lost the condition needed to establish dependency presence at the
derive.

The catalogue entry uses the existing stable release-family rule with
minimum 1.0.1. The registry archives below match the checksums in the
scratch Cargo locks. Each inspected facade pins the same release of
`defmt-macros` and exports the `Format` trait and derive.

| Package | Release | SHA-256 |
| --- | --- | --- |
| `defmt` | 1.0.1 | `548d977b6da32fa1d1fda2876453da1e7df63ad0304c8b3dae4dbe7b96f39b78` |
| `defmt-macros` | 1.0.1 | `3d4fc12a85bcf441cfe44344c4b72d58493178ce635338a3f3b78943aceb258e` |
| `defmt` | 1.1.1 | `e2953bfe4f93bbd20cc71198842756f77d161884c99ebbabc41d80231ded88d1` |
| `defmt-macros` | 1.1.1 | `bad9c72e7ca2137e0dc3813245a0d282fd6daad32fd800af018306a9169b5fe8` |
| `defmt` | 1.2.0 | `e4a0795ac740cb54d7b3775c9c17345f6aaecf884c01733b39d6017738e0e3e1` |
| `defmt-macros` | 1.2.0 | `840bb056bd99c495c9188198a258ab787c79f306d864db3e6e8451442d6d8366` |

On pinned Rust 1.98.1, a scratch crate with
`defmt = { version = "=1.0.1", optional = true }` and
`[features]` mapping `defmt = ["dep:defmt"]` passed
`cargo check --offline --locked` with and without `--features defmt`.
The same check passed with 1.1.1 and 1.2.0. With the feature enabled, the
expanded source includes `impl defmt::Format for State` for
`#[cfg_attr(feature = "defmt", derive(defmt::Format))] pub struct State {
pub count: u8 }`. The consumer also checks `State: defmt::Format`.
The initial exact 1.0.0 fetch exited 101 because that release is yanked.

A separate compiler control patched only the local copy of
`defmt-macros` 1.0.1. It appended a sibling
`type Option<T> = ::core::result::Result<T, ()>;` to the derive's output.
The same written return type `Option<u8>` resolved to the standard option
without the feature and to the generated alias with the feature. Both
configurations passed the compiler with type assertions. The graph's
package-override control continues to withhold the sibling target.

The graph tests cover nested guards, the unrelated manifest override,
an override of the implementing crate and use in the attribute position.
All 64 focused tests pass. Ordinary search refreshes a module-62 store
that withheld `Option`. Module 63 records the named library target under
the existing assumption, and a second search reuses the refreshed graph.
