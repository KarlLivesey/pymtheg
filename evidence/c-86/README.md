# C-86: exact inherent slice owners

The change names only the compiler-proved `core` or `alloc` descriptor
`slice/impl#[[T]]method().`, with exactly one slice module, the inherent
impl/type-parameter/method positions, the standard-library source marker,
and no trailing descriptor. A registry version merely named `core` or
`alloc` is rejected by this new case. The path
is `slice::[T]::method`; the declaring unit remains distinct. Arrays, trait
objects, pointers, other element spellings, qualified owners, trait markers,
other descriptor kinds and package lookalikes remain withheld.

The focused unit test fails on main `e9747455` at the new slice path
assertion. The candidate passes the exact-shape negatives and existing
nominal controls. The real pinned Rust fixture compiles, runs a cold and
cached warm compiler route, and publishes five concrete/generic slice
calls. Their complete stored rows are warm-identical, with original
`blocked` and uncertainty facts retained in `routeOff` while publication
still clears open guards. Generic and dynamic trait dispatch, nominal and
blanket implementations sharing the spelling `Thing`, arrays, `dyn Any`,
and the standard blanket call remain unresolved. Existing `Vec` and
`Bag<T>` positives and source-proven `str::len` precedence remain intact.

The initial older-edge replay compares exact source inputs and the same
raw compiler cache, using the same fixed graph project identity in separate
stores. It uses `indexProject` with the production coordinator and default
heap. In both cold and warm comparisons:

- all 35,895 prior definite ripgrep rows are byte-identical;
- 379 formerly open calls publish a slice library target;
- two additional offers remain withheld for opaque expansion, changing
  only their explanatory outcome;
- all 379 new stored rows are identical between cold and warm.

Main before C-81 has 16 pre-existing warm target changes, all written
`None` references. The baseline and candidate have exactly the same 16
changing IDs; C-86 adds no warm target churn. Those changes are reported
separately, not counted as slice gains or silently normalized away.

Full production joins on the C-84 captured inputs compare every prior
checkout answer, library key, per-site trace and enclosing function trace
against the base implementation on matching artifact bytes:

| Input | Prior checkout answers preserved | Prior library keys preserved | New exact slice joins |
| --- | ---: | ---: | ---: |
| Ripgrep | 18,277 | 13,295 | 381 |
| Nushell | 237,887 | 131,902 | 3,931 |
| Jujutsu | 116,716 | 65,198 | 1,608 |

The slice restriction is narrower than C-84's general slice-shaped owner
observations. It excludes five Nushell and ten Jujutsu forms outside the
exact `[T]` descriptor accepted here.

The unchanged production library-offer decider was invoked in scratch over
the verified stored Nushell/Jujutsu analysis facts, with only new slice
answers attached. It offers 3,458 / 1,478 and withholds 473 / 130 for opaque
expansion. All 12,087 / 5,325 original open-guard values checked in the
accepted offers remain in their route-off evidence. These are verified
join/offer gains, not a recomputed Nushell or Jujutsu corpus score. No
source-only lookup, opaque gate or candidate-set rule is replaced by that
measurement. Ripgrep's 379 gains above are actual published graph targets.

The scratch adapter exports the existing private offer decider from a
copied build file; it does not modify product source. It supplies no new
source-resolution evidence and therefore records only offer actions and
retained guards, not configuration-selection labels or final target scores.

The historical pre-integration old-build command probe uses an ordinary trusted graph
checkpoint in the same physical root. At unchanged module version, a warm
search stays `unchanged` and serves the five old unresolved slice rows. An
ordinary explicit index refreshes all five targets using cached SCIP. A
diagnostic module-version change makes warm search `updated` and also
refreshes all five targets. Every step retains the same raw compiler route
key. A production module version increment is therefore required after
C-81's version change lands; raw SCIP remains reusable.

Raw artifact digests are preserved in the per-input join receipts:
Nushell `f5bf7e6da15bc100199c21fa4eca58511921d7e9c7477a7d220364bf507dd030`,
ripgrep `0a39e0303dc2d3a33edb7af8123e00175502663b0a17cb68ff602259160eb741`,
and Jujutsu `003854d76eaca9c6aecd9eca85e23a723694cfb25ba2c82f11a9c2505f015d79`.
All copied inputs and full records remain outside Git. No dependency
installation, larger heap or new corpus pin was used. The original
Nushell parse failures remain untouched.

Scripts: `joins.mjs` compares complete joins; `gates.mjs` invokes the
unchanged production offer decider on stored analysis facts;
`compiler-fixture.mjs` supplies the real positive/negative fixture used by
the focused test; `replay.mjs` and `audit.mjs` perform the matching-ID
ripgrep replay; `upgrade.mjs` checks ordinary old-checkpoint command paths.

## Integrated main validation

After merging exact main `959bda946ca147f1115bdb37c103a1b34870ae0b`,
Rust module version advances from 55 to 56. The four focused Rust files pass
33 tests with no failures or skips. The current-main ripgrep comparison
preserves all 35,895 prior definite complete rows in both phases, publishes
379 slice targets, and withholds two opaque offers. The 7,052 checked
route-off fields remain intact. All 38,546 rows are cold/warm-identical for
each build. C-81 removes the historical 16-target churn described above;
none remains in this integrated comparison. See `integrated-audit.json`.

The production persisted upgrade starts from a fresh version-55 graph made
by exact current main. Ordinary warm search updates its five unresolved
slice calls to library targets; a repeated warm search is unchanged.
Restoring that same old graph and running ordinary explicit index also
refreshes all five. Each candidate path reuses the same raw SCIP digest
and route key. See `integrated-upgrade.json`. An earlier attempt to reuse
a pre-C-80 version-54 checkpoint became stale; it is retained privately as
a diagnostic and is not counted as upgrade acceptance.

## Descriptor-consumption review correction

The draft head `f81c9d1f` accepted two malformed external descriptors:
``slice/impl#[`[T]`]iter(`` and ``slice/impl#[`[T]`]iter().[``. The production
parser returned the same method shape after either an absent method closer
or an ignored incomplete suffix. The exact new production-join assertion
fails on that head with library-answer counts `[1, 1]`, expected `[0, 0]`.

Parsing now records whether it consumed every descriptor and closing
syntax, including quoted names and the method disambiguator. Only the new
slice proof requires that flag. The existing path/kind decoding is retained;
explicit malformed nominal controls keep the previous decoding. The new
production-join fixture withholds both malformed slice forms and accepts
the valid pinned compiler descriptor. Additional incomplete quoted-tail
and nested-delimiter controls also stay withheld.

The final pinned build and 34 focused Rust tests pass. The same-byte joins,
current-main ripgrep comparison and ordinary persisted version-55 → 56
upgrade are repeated after this correction; the bounded review receipts
record preservation of the earlier accepted results.
