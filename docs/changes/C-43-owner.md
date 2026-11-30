# D24 impl owner evidence

The Rust module is version 51. Library impl ownership no longer depends on
whether the self name is a single uppercase letter. SCIP encodes both a
blanket parameter `Value` and a concrete type `Value` as `[Value]`; even a
same-named concrete type occurrence elsewhere cannot prove which an external
impl declares. Bare trait-impl owners are withheld, including concrete bare
owners, until declaration evidence becomes available. No external impl source
is reparsed and no second resolver is introduced.

An inherent impl descriptor proves that its owner cannot be a type parameter:
Rust forbids inherent impls on type parameters (E0118). Simple nominal self
forms retain their answers, including the concrete type `X`. A trait impl's
simple constructor `Item<T>` is concrete because Rust has no higher-kinded
type parameters; rust-analyzer normalizes transparent aliases in its self
type. Other forms, including references and associated projections, are
withheld when this join cannot prove their owner. This deliberately reduces
coverage for bare concrete trait impls, including primitive trait impls;
source-only targets are preserved by the existing resolve policy.

Regression coverage includes the external blanket `impl<Value> Go for Value`
beside `X::named`, a same-named module type, a generic concrete constructor,
and a transparent identity alias. The real fixture must report route state
`used`; a partial or unavailable run fails the regression. Checks and their
scope are recorded in `evidence/c-43-owner/checks.md`.

The historical C-43 corpus figures predate this owner gate. No new corpus
coverage percentage is claimed by this repair. The existing join counter
`unapplied:library-blanket` also includes these unproved owners; it is not
proof that every withheld impl is actually blanket.
