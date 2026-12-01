# C-88: pure-zero detached ordinary calls

Work checkpoint on main `e9747455`; manager initial diagnosis is commit
`e1842ffd`. That initial.md is manager-owned and unchanged here.

The extractor recognizes only an ordinary nonoptional call whose
parenthesized callee is a comma with literal token `0` on the left and a
nonoptional property access on the right. It retains the original full
callee range and `(expression)` name, and feeds the right member to the
existing call proof. New/tagged calls, other comma operands, computed
members and optional forms remain unsupported.

Recovery is withheld for dynamic scope, direct eval, binding writes and
writes through the receiver namespace, including const aliases. A focused
control exposed a nested namespace-write gap in the intermediate patch;
that intermediate candidate index was terminated before completion and is
not an acceptance result. The corrected build is frozen for the final
Material UI replay. The pre-existing direct-call mutation proof is unchanged.

Seven focused controls pass: checkout and declared CommonJS var members,
full original range/name, effectful/unsupported callees, dynamic scope and
receivers, rebinding, member writes, global rebinding, nested writes,
const-alias writes, union ambiguity and failed declarations. The base build
fails the new checkout recovery assertion. A related 98-test library/member
and reader suite passed before the final nested-write guard.

The fixed installed Material UI input is copied read-only from the retained
C-71 preparation, at `63c1adaf0e2713bf772f07356c568441f310ad46`. The new baseline
cold/warm index completed with 28,585 files, 479,866 links, and the original
single template syntax failure. Candidate cold/warm is pending. Both stores
use graph project identity `c88-material-ui`; full unrelated-row comparison
will precede promotion. Scores remain before D20 module credit.

The persisted old-build command probe shows that neither warm search nor
ordinary explicit indexing refreshes an unchanged old TypeScript module
version. A diagnostic module-version change refreshes the target through
warm search. No index.ts change is made while C-69 owns it. Final production
version coordination and upgrade verification remain pending.

All heavy work uses the pinned server, the existing installation and default
heap. Raw inputs and machine-specific records stay outside Git.
