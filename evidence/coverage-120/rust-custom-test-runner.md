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
