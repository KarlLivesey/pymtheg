# Impl owner checks

Base: a3f12e35c3d67794c9ad8f0f2cd2a5bd63dbdba2.
Checks ran on the pinned development server with Node 24.21.0,
rust-analyzer 1.98.1 (48a229c), rustc 1.98.1 and Cargo 1.98.1.

Commands (each through `pymtheg-dev --name owner-evidence --`):

- `npm run build:core`: passed.
- `npm run format:check`: passed.
- `node --import ./test/isolated-config.mjs --test test/graph-rust-library-owner.test.mjs`:
  2 passed, zero failures or skips, including the real external-dependency
  fixture. The route reported `used`. Blanket `Value` and transparent
  identity-alias owners were withheld; inherent `X` and constructed generic
  `Item<T>` owners retained their library answers.
- Changed-source/test Prettier check after the expanded fixture: passed.
- `git diff --check`: passed.

The new regressions exercise the production normalizer and the complete
index/store path. No corpus remeasurement or full repository suite is claimed.
A broader run of the existing toolchain/integrity test files was still in
progress when this owner-only candidate was recorded; it is not counted here.
