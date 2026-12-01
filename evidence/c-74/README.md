# C-74 configured independent package root

Evidence for [C-74](../../docs/changes/C-74.md). All commands ran on the
pinned dev server (Node 24.21.0) from a checkout of this change. The coverage-120 graph build `f3f8c17c` was rebuilt
there and reproduced digest
`1e45e3a83da610691039e85b908590c82b9f71ed8d82843e15d2892f64c3e76d`.

- `rootonly-results.json` and `configured-results.json` are the
  `run.mjs --installed` results for `ionic-team/ionic-framework` at
  `5a3edc359bd8df184a5e59ed4ec8dd87d96f176d`. The first used an empty
  selection (`--install-roots` with `{"schema":1,"pins":[]}`), the second the
  checked-in `sweep/install-roots.json` (`core`). Install arguments show
  scratch as `$PYM_SCRATCH`. Both come from the first revision of the
  runner, whose record fields (`installRoots`, `install.roots`) have since
  become `installRoot` and `install.root`. The graphs are unchanged.
- `configured-final-results.json` is a replay of the configured run with the
  final runner (one root per pin, workspace scope checks, dependency search
  and content-hashed checkout walk). It recorded `configured-root` and was
  not declined. Its export again gives
  86,081 Level 2 links with 775 merged globals, and `audit.mjs` against the
  same root-only attempt produced a byte-identical `audit.json`.
- `rootonly-export.json` and `configured-export.json` are their
  `coverage-export.mjs --refresh` exports: TypeScript Level 2 is 67,901 and
  86,081 of 118,874 links, the second with 775 merged environment globals.
- `audit.mjs` compares the two stored graphs site by site (file, module, kind,
  range and target name). It records resolved targets, library units, symbols,
  versions and the manifests the versions came from, under the export's
  Level 2 rule. `audit.json` is its output, with up to 12 deterministic
  samples per category.

Reproduce, with `BUILD` holding the rebuilt `f3f8c17c` and `PINS` a manifest
holding only the Ionic entry of `sweep/repos-120.json`:

```
node scripts/sweep/run.mjs --local-build "$BUILD" --manifest PINS --installed \
  --install-roots EMPTY --scratch ROOT_ONLY --output ROOT_ONLY/results.json
node scripts/sweep/run.mjs --local-build "$BUILD" --manifest PINS --installed \
  --scratch CONFIGURED --output CONFIGURED/results.json
node scripts/sweep/coverage-export.mjs --refresh --results DIR/results.json --scratch DIR --output DIR/export.json
node evidence/c-74/audit.mjs ROOT_ONLY_ATTEMPT CONFIGURED_ATTEMPT > audit.json
```

`*_ATTEMPT` is the `attempt` directory named in each results file, under
its scratch.

Sampled sources and installed declarations in the configured checkout:

- `core/package.json` declares `@stencil/core` `^4.45.5` and
  `@playwright/test` `^1.65.1`. `core/package-lock.json` pins
  `@stencil/core` 4.45.5 and `@playwright/test`, `playwright` and
  `playwright-core` 1.65.1. No scripts run on install.
- `core/node_modules/@playwright/test/index.d.ts` is
  `export * from 'playwright/test'; export { default } from 'playwright/test';`.
  `core/node_modules/playwright/types/test.d.ts` declares
  `export interface TestInfo` and `export const expect`.
- `core/node_modules/@stencil/core/testing/index.d.ts` has
  `export { newSpecPage } from './spec-page'`. The source is
  `import { newSpecPage } from '@stencil/core/testing'`.
- `core/src/jest.d.ts` is `declare namespace jest { interface Matchers<R> {
  toHaveShadowPart(part: string): R; } }`. Its `R` is one of the two
  withheld links.
- The root-only checkout has no `core/node_modules`, and its root
  `node_modules` (413 entries) has no `@stencil` or `@playwright` scope.
