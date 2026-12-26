# Contributing to Pymtheg

Contributions are accepted under the MIT License ([LICENSE](LICENSE)). By
submitting a contribution you confirm that you have the right to submit it
under that licence.

New source files start with the line `SPDX-License-Identifier: MIT` in a
comment (after a shebang, if any). `node scripts/spdx-tags.mjs` adds it;
`test/licence-tags.test.mjs` checks it.

## Change and test

```sh
npm ci --ignore-scripts
npm test -- test/plan-versions.test.mjs   # build what changed, run one file
npm test                                  # every test but the heavy ones
```

The first build takes about a minute, one after an edit a few seconds. Add
`--test-name-pattern="some words"` to run one test of a file. Tests must run
through this command: it gives them settings and folders of their own. A
browser journey (`test/*.browser.mjs`) needs `npm run build`, then
`node --import ./test/isolated-config.ts test/NAME.browser.mjs`.

Where things are:

| Folder in `src/` | What it holds |
|---|---|
| `shared`, `storage` | values used everywhere; the project's files and databases |
| `language`, `semantic`, `analysis`, `behaviour`, `backends`, `contracts`, `reporting` | the `.pym` language: reading, checking, running and generating from a design |
| `graph` | the code graph; each language is a folder in `graph/languages` |
| `architecture` | documents, plans, versions and links to code |
| `cli`, `mcp`, `studio` | the three ways in; Studio's page is in `web/src` |

## Lint

`npm run lint` runs ESLint with the shared recommended rules for JavaScript,
type-aware TypeScript and React hooks (`eslint.config.mjs`). Prettier owns
formatting (`npm run format:check`); the lint configuration turns off any rule
that would compete with it. The lint command treats missing React Hook
dependencies as errors. Local notes and generated analysis artifacts are
excluded from lint.

Every finding fails lint; there is no suppressions baseline. Fix new findings,
or, where a rule is wrong for one line, use an `eslint-disable-next-line`
comment that says why.

## Publishing

The owner publishes, by pushing a version tag (`v0.9.17`): the Release
workflow runs the tests at that commit, publishes to npm and makes the GitHub
release. The version is in three places that must agree: `version` in
`package.json`, both root `version` fields in `package-lock.json`, and
`identity.version` in `src/shared/identity-values.ts`
(`test/package-version.test.mjs` fails if they differ).
