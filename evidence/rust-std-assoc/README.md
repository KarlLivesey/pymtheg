# Std trait associated functions through checkout type paths

`Type::default()`, `Type::from(x)`, `Type::from_str(s)` and other associated
functions of std traits, called on checkout types. The rule has the same
shape as the receiver-side probe in `resolve-std-probe.ts`.

## The rule

Two conditions come first: the type has no inherent function of the name,
and one std trait in scope has an item of it (no checkout trait member of
the name, no unplaceable import, no std glob). Then:

- **Parameterless trait** (`Default`, `FromStr`): the type has at most one
  impl (E0119). A single written impl is the call. A std derive (with no
  written impl and no std blanket impl of the trait) links the std trait
  item.
- **Trait with a parameter** (`From<T>`): the call is the one written impl
  whose parameter is the argument's type. Path calls now record the typing
  recipe of their one argument. Coherence (E0119) keeps any other impl,
  blanket or written, from applying to that pair. With no match, or an
  unknown argument type, the call stays withheld.

rustc 1.98.1 reproducers, run with `rustc/run.sh`:

| Reproducer | rustc | What it shows |
| --- | --- | --- |
| `a_from_by_argument` | compiles | The argument's type selects one of two `From` impls. |
| `b_from_no_impl` | E0277 | No impl applies, and the call is withheld. |
| `c_default_twice` | E0119 | A derive and a written impl cannot both exist. |
| `d_inherent_default` | compiles | An inherent `default` wins, so the rule requires none. |

The rule withholds whenever a source it cannot read could add an inherent
function of the name:

- a non-std derive or attribute macro on the type, as `implementedOutside`
  reports it;
- a macro in the type's declaring module, or at a call site inside the
  type's crate (E0116 confines inherent impls to that crate);
- an impl in a file no module declares, when the type name it writes could
  mean the type.

## Corpus run

The baseline is #257's head `56ec8c74`; the candidate is this branch at
`65868acd`. Both use the 19 finished Rust pins, the same commands as
`evidence/rust-macro-scope-names`, `compare.mjs` over every Rust link, and
`sample.mjs`.

+18 links: 13 `default` calls link the std trait item through a derive, and
5 link written `impl Default` functions. **0 lost, 0 changed target.** Rust
Level 2 is unchanged at two decimals (48.67%). All 11 sampled sites (seed
`rsa-1`, at most 3 per repository) are right, among them ripgrep's
`PartialErrorBuilder::default`, helix's `CompletionState::default`, ratatui's
`Tabs::default` and `RatatuiLogo::default`, and axum's `Self::default` in
`impl FromStr for RangeSpecs`.

The baseline holds about 3k such withheld calls (`default` 2,012, `from`
722, `from_str` 110, `try_from` 107). Re-indexing helix with the refusals
counted shows what stops the rest:

- the type carries a non-std derive or attribute macro (serde);
- the type's declaring module holds such macros;
- an unknown library import at the call could be a trait;
- for `from`, the argument's type is unknown, or no single written impl
  matches it.

The first two need the derive and attribute macros' own source to show they
write no inherent function. That is the dependency-source work.
