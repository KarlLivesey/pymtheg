# Rust custom test runner

On the TiKV pin `2c38416a1ff57dc9eddaf627d862d4295e3a5347`,
crate-level `#![test_runner(test_util::run_tests)]` supplies the custom
test harness. The baseline treated the written attribute as a possible
procedural rewrite. Its opacity then propagated to the declared modules.

The pinned May nightly (`23a3312d9`) built and ran the control with
`rustc --edition=2021 --test`. The runner checked that the harness
passed exactly one `#[test_case]`, called it, and the case printed
`written helper called` through its ordinary written function.

The same compiler built a proc macro named `test_runner` that replaces
its input with a differently named function. A qualified invocation
worked and could call that replacement, including through a crate alias
named `test_runner`. Importing the macro and using
the bare spelling gave E0659 for the conflict with the reserved builtin.
The parser therefore recognizes the bare builtin and still treats
qualified paths as macro applications.

The builtin changes how the compiler invokes tests. The graph still
applies its conditions and opacity checks to test markers and other
attributes. This control supplies no corpus score.

## Exact TiKV source-only replay

Build `cb35bb8d` used Node 24.21.0 at its default heap. Its runtime digest
was `897310c88350dd87fb449ffa21643ab584a12104ce14178295205d8a900dd70b`.
Cold and warm indexing both finished with zero failed files. Warm indexing
reused all 1,324 files.

| Source-only graph | Rust links | Level 2 | Assumption-backed |
| --- | ---: | ---: | ---: |
| Integrated baseline `97ec3d8b` | 634,507 | 163,558 | 3,967 |
| Test-runner candidate | 634,829 | 167,813 | 3,971 |

A read-only graph comparison found 4,255 additional definite targets, zero
withdrawals and zero replacements. It matches sites by file, link kind,
written name and source range, then compares the checkout declaration or
library identity. The comparison SHA-256 is
`134dee144cb9a8f7aafdbed183e7a208bb26bcdfe273c1595e63db15d8cedfaf`.
The run and export SHA-256s are
`9dd2af87eef70337231d0c9c2b17b858e102a18993b2aeeb0f97ecacf8415f20`
and `e0cf2a90f7a5ad297fe13a115a7e410c17879ae35e1f03b8496b18e8e614e6ac`.
The 193 attribute and macro-scope tests passed.
