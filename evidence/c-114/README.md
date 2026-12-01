# Bevy conditional glob lookup

The C-112 scratch replay reaches the `compile_error!` call in
`bevy_reflect`'s `__macro_exports::auto_register` scope after
6,938,196 lookup entries. A diagnostic copy of that resolver and request
recorded the first 320 entries inside that lookup before stopping
deliberately. The observations preserve the original resolver decisions.
[Trace excerpt and input hashes](compile-error-probe.json)

The written call is present under
`all(not(feature="auto_register_inventory"),not(feature="auto_register_static"))`.
The ordinary macro lookup visits `super::*` and also follows
`__automatic_type_registration_impl::*`. The latter requires
`any(feature="auto_register_static",feature="auto_register_inventory")`.
The lookup of its module head therefore carries both mutually exclusive
predicates. No declaration matches. It falls through to the crate root,
where each of the bare glob paths starts another type lookup with the
same predicates. The trace visits `error`, `fields`, `from_reflect` and
`generics` this way. The repeated lookups run under different ancestor
sets. In the prior 16-million-entry run the contextual memo frequently
rejected a variant that required an absent ancestor.

To reproduce the trace, copy the C-112 `replay-with` build and
`substituted.v8` to fresh scratch. Instrument the existing `find`,
`inScope` and `perGlob` entries. Enable recording on the outer
post-export `compile_error` lookup from the scope above. Record the
query, parent, active import, visible declaration candidates and glob
destinations. Stop after the 320th entry. The input hashes are in the
receipt. This is an analysis replay with a substituted parse result.
[C-112 request provenance](../c-112/README.md)

In a second diagnostic, the resolver tested the two predicates before
following that exact written glob. The existing cfg solver returned
false on their conjunction. Omitting the edge for this one Bevy call
throughout the replay moved the 16-million-entry stop from 33,100 to
492,317 completed post-export lookups. The next outer lookup was the
`bevy_image::TextureAccessError` import in
`crates/bevy_sprite/src/picking_backend.rs`. The active nested lookup
was `bevy_ecs::prelude` in `bevy_image`. This is a site-specific causal
control. It reached its operation limit and emitted no graph outcomes.

Restricting the omission to outer post-export decisions reached the
same 492,317 completed lookups and the same outer import. Its deepest
observed lookup at the limit was `bevy_picking::backend::prelude`.
The replay advances with the original setup and helper stabilization.
[Post-export-only receipt](conditional-glob-post-export.json)

The scratch grammar also produced a second request with all 24 failed
parses replaced by fresh parses of the pinned source. It has 687 more
parsed symbols and 10,357 more parsed links than the original. All 2,015
other file records and all 104 context records match the capture.
[Diagnostic and request receipts](conditional-glob-replay.json)

With all 24 parses refreshed and the original glob traversal retained,
the replay completed 34,406 post-export lookups and reached the same
`compile_error` call at the 16-million-entry limit. The single-edge
control on that request completed 135,199 post-export lookups. It
stopped inside a `writeln!` lookup in
`crates/bevy_dev_tools/src/picking_debug.rs`, while looking up
`bevy_app::prelude`. The preceding phase counts equal the all-recovered
run with the original glob traversal. Both runs reached their limits
before publishing any graph outcome.
[All-recovered replay](all-tuple-parses-replay.json)
[All-recovered single-edge control](all-tuple-parses-conditional-glob.json)
