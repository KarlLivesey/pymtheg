# C-99 Deno manual dependency lookup

The exact C-82 Effect build
`ea70f7853178f4485d4de8fd9484686a3d6bc18f3bc929a522464ab20e748fc3`
left 41,988 `deno-import-unverified` links in `packages/effect/` in each
mode. The existing attribution script identifies 31,465 links for
`@effect/vitest` and 5,753 for `@effect/vitest/utils`. In the installed
capture, the compiler dependency reader resolves the root
`node_modules/@effect/vitest` directory to the captured
`packages/vitest`. From the sample test directory it finds no nearer
entry. The source-only capture supplies no such link.

Pinned Deno 2.9.8 controls show that a nearer package wins in manual
mode, including a link outside the checkout. The current dependency
reader safely refuses that outside link. Its directory lookup returns
the same absence result for a physically missing path and for the
outside link.

| Fixture | Deno selects | Current nearer realpath result |
| --- | --- | --- |
| Root link only | root provider | absent |
| Nearer link within the checkout | nearer provider | captured nearer path |
| Nearer link outside the checkout | outside provider | absent |
| Nearer dangling link | root provider | absent |

A root-link proof needs to distinguish a missing nearer candidate
from an unverified one. It also needs to track that distinction in
dependency invalidation, so adding an inaccessible or outside link
withdraws an earlier root target. The C-98 compiler control gives
another boundary. A parent segment after a symlink component can
change the physical destination, so an exact path proof needs to
account for symlink spelling before lexical normalization.
[Runtime controls](manual-lookup-controls.sh)

These are input and runtime observations. The 37,218 attributed links
are a cohort size. Recovery on the production graph remains unmeasured.
