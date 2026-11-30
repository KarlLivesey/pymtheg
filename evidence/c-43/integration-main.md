# C-43 checkout answers on current main

The integration at `5b2fd593d2a24c53ebde8f6f8147ccf484cf04ee` uses Rust
module version 49. It keeps main's graph cancellation and publication
ownership and preserves the clean-machine acceptance wording. The quick
start now describes both optional toolchains and the effects of trusting
a Rust checkout.

The repository formatting check and every unit test passed on the
pinned dev server. The run recorded 3,749 passes, zero failures and
zero skips, including the real rust-analyzer toolchain cases.

A separate preview that also included conditional module handling at
`89c0be83` passed 111 Rust and graph-cancellation tests. The independent
integration above is the source checked for this pull request.
