# Rust methods of a type parameter's bound traits (rule 2, part 1)

Same command and 8 repositories as `evidence/rust-methods-1/`, this branch
against the rule 1 branch.

Re-measured on current main (`9d3854b1`) with the rule 1 branch merged:
**43.29% → 43.32%**, the same 120 sites. Earlier base: **46.59% → 46.63%** (+120 links: alacritty 112, ratatui 5,
ripgrep 2, axum 1). Site by site: 0 lost, 0 changed target, 0 new or removed
sites.

rustc 1.98.1 check: with `V: Tr` and an in-scope `impl<T> Ext for T`, `v.m()`
on `v: &V` selects `Tr::m` (same probe step); `v.n()` on `v: V` with
`Tr::n(&self)` and `Ext::n(self)` selects `Ext::n` (earlier step). So only
first-step bound methods are linked.

Wrong-link sample: 30 lowest `sha256("rust-methods|repo|file|line|name")`,
one per repository first. All 30 right against the pinned source: alacritty
`ctx.*` with `A: ActionContext<T>` (21) and `dimensions.*` with
`D: Dimensions` (7, trait in `grid/mod.rs`); ratatui `shape.draw`
(`S: Shape`) and `backend.append_lines` (`B: Backend`); axum
`executor.execute` (`E: Executor`); ripgrep `matcher.capture_index`
(`M: Matcher`, sibling crate).

Not gained yet: serde's ~400 generic receivers (`deserializer.deserialize_*`
with `D: Deserializer<'de>`) carry the right bounds, but the bound name's
lookup is held by macro opacity in those modules (`opaque-item-may-shadow-name`).
