# Contributing to Pymtheg

Contributions are accepted under the MIT License ([LICENSE](LICENSE)). By
submitting a contribution you confirm that you have the right to submit it
under that licence.

New source files start with the line `SPDX-License-Identifier: MIT` in a
comment (after a shebang, if any). `node scripts/spdx-tags.mjs` adds it;
`test/licence-tags.test.mjs` checks it.

## Lint

`npm run lint` runs ESLint with the shared recommended rules for JavaScript,
type-aware TypeScript and React hooks (`eslint.config.mjs`). Prettier owns
formatting (`npm run format:check`); the lint configuration turns off any rule
that would compete with it. The lint command treats missing React Hook
dependencies as errors. Local notes and generated analysis artifacts are
excluded from lint and its baseline.

Code written before ESLint was added has recorded findings in
`eslint-suppressions.json`. ESLint ignores those, by file, rule and count, and
reports every new finding. When a change removes recorded findings, run
`npx eslint . --prune-suppressions` and commit the smaller file. Do not add
entries to it: fix new findings, or, where a rule is wrong for one line, use
an `eslint-disable-next-line` comment that says why.

## Publishing

The owner publishes by hand; no script or CI job publishes. You need an npm
account with publish rights: `npm login`, then `npm whoami` must print it.

1. Choose a version not yet on npm (`npm view pymtheg versions`); npm refuses
   to publish a version that already exists, even one that was unpublished.
   Set it in the three places that must agree: `version` in `package.json`,
   both root `version` fields in `package-lock.json`, and `identity.version`
   in `src/shared/identity-values.ts` (`test/package-version.test.mjs` fails
   if they differ). Merge that change to `main`.
2. From an empty directory, on a clean checkout of `main`:

   ```sh
   git clone https://github.com/KarlLivesey/pymtheg.git && cd pymtheg
   npm ci --ignore-scripts
   npm run build
   npm test
   npm pack --dry-run   # name, version and file list
   npm publish
   ```

   Check the `npm pack --dry-run` list: it must match the file count the
   acceptance gate's `tarball-contents` step reported for the same commit, and
   any change from the previous release (if there is one) must be intended.
3. From another empty directory, check the published package:

   ```sh
   npx pymtheg@<version> --version
   ```
