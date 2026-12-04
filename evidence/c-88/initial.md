# TypeScript calls through `(0, receiver.member)`

The retained C-71 installed graph for Material UI
`63c1adaf0e2713bf772f07356c568441f310ad46` has 27,050 unresolved calls
named `(expression)` with reason `no-symbol`. Matching each stored range
to captured syntax gives 25,611 with a numeric zero followed by a member
read through the comma operator. These are 14,735 `_jsxRuntime.jsx`, 126
`_jsxRuntime.jsxs` and 10,750 `_createSvgIcon.default` sites. They have
the same parsed call form across 10,750 generated CommonJS files.
[Installed pin evidence](https://github.com/KarlLivesey/pymtheg/pull/89)

A scratch copy of the compiled TypeScript extractor from preview
`2e0e1859` redirected this exact callee shape to the existing member
lookup and preserved the original stored site range. The TypeScript
sources, package metadata and dependency lock in that preview match
the retained baseline graph's build `f3f8c17c`. A fresh scratch copy
received the same tracked files and installed dependencies. With
pinned Node 24.21.0 at its default heap, both indexes completed with
exit 2 and the one original template syntax failure. Warm reused
the analysis for all 28,585 files.

The C-74 site auditor paired all 479,866 link sites with zero duplicate
keys. It counted 14,861 unresolved-to-library transitions and no
losses or changes to the identities it checks. Level 2 was 352,141
before the experiment and 367,002 after, before D20 module credit.
Both graphs retain 911 merged globals. The scratch extractor recovered
the two JSX runtime members and left the `_createSvgIcon.default`
cohort unresolved. [Site comparator](../c-74/audit.mjs)

Focused controls recovered a checkout module member, a declared
CommonJS package member and `Math.max`. The same member after an
effectful left operand, `(effect(), ns.called)()`, stayed unresolved.
The existing separate link to `effect` kept its target.

This experiment gives a bounded candidate for ordinary calls. It
retains the callee's full written range and delegates member ownership
to the existing checks. The two databases had distinct project IDs,
so the comparison used canonical sites and target descriptions. An
implementation replay should seed both stores with the same project ID
and check complete row identity for all other sites before using the
result in the cohort score.
