# TypeScript/JavaScript: uncovered links ranked by language feature

Measurement only. Main `ce84f4d8`, the 40 TypeScript pins of `sweep/repos-120.json`,
source-only and installed modes, default 60-minute wall limit, dev server under
shared load. Each pin is scored from its installed graph when that finished, else
from its source-only graph (the coverage-120 pairing).

## Level 2

**4,212,510 of 4,872,542 links (86.45%) on 39 scored pins.** That is 172,778 links
short of 90%. Source-only alone is 71.34%. The 37 installed graphs alone are 88.53%.
`microsoft/TypeScript` hit the wall limit in both modes, so it is unscored here (a
150-minute source-only retry is running). Babel's installed attempt hit the wall
limit, and Fresh's install was unavailable; both are scored source-only. Every
per-pin figure matches the earlier module-67 export exactly.

| Repository | Scored from | Links | Level 2 | Source-only | Installed |
| --- | --- | ---: | ---: | ---: | ---: |
| microsoft/TypeScript | unscored (wall-limit / wall-limit) | – | – | wall-limit | wall-limit |
| pingdotgg/t3code | installed | 162,086 | 95.97% | 76.72% | 95.97% |
| withastro/astro | installed | 152,438 | 92.63% | 81.29% | 92.63% |
| nestjs/nest | installed | 165,289 | 95.28% | 77.13% | 95.28% |
| excalidraw/excalidraw | installed | 104,329 | 96.16% | 72.84% | 96.16% |
| vitest-dev/vitest | installed | 116,156 | 84.46% | 78.89% | 84.46% |
| mermaid-js/mermaid | installed | 125,416 | 90.70% | 76.44% | 90.7% |
| trpc/trpc | installed | 107,202 | 93.14% | 75.94% | 93.14% |
| puppeteer/puppeteer | installed | 58,228 | 93.22% | 78.75% | 93.22% |
| colinhacks/zod | installed | 80,919 | 95.72% | 84.47% | 95.72% |
| vitejs/vite | installed | 55,564 | 87.39% | 75.89% | 87.39% |
| reduxjs/redux-toolkit | installed | 57,138 | 83.88% | 66.97% | 83.88% |
| honojs/hono | installed | 72,391 | 94.46% | 75.63% | 94.46% |
| react-hook-form/react-hook-form | installed | 48,870 | 79.54% | 47.04% | 79.54% |
| vercel/turborepo | installed | 53,453 | 76.60% | 69.16% | 76.6% |
| dexie/Dexie.js | installed | 36,449 | 58.56% | 56% | 58.56% |
| changesets/changesets | installed | 12,616 | 90.01% | 21.44% | 90.01% |
| oclif/core | installed | 14,183 | 97.65% | 87.37% | 97.65% |
| pmndrs/zustand | installed | 7,112 | 85.18% | 69.08% | 85.18% |
| yargs/yargs | installed | 12,204 | 54.25% | 43.24% | 54.25% |
| remix-run/react-router | installed | 97,674 | 91.02% | 67.54% | 91.02% |
| sveltejs/svelte | installed | 77,833 | 91.38% | 81.19% | 91.38% |
| vuejs/core | installed | 90,561 | 93.90% | 79.07% | 93.9% |
| nuxt/nuxt | installed | 136,285 | 91.36% | 75.73% | 91.36% |
| denoland/fresh | bare | 19,450 | 57.02% | 57.02% | install-unavailable |
| ionic-team/ionic-framework | installed | 118,880 | 73.95% | 58.83% | 73.95% |
| babel/babel | bare | 252,767 | 50.90% | 50.9% | wall-limit |
| rollup/rollup | installed | 133,578 | 57.74% | 57.03% | 57.74% |
| storybookjs/storybook | installed | 439,932 | 87.27% | 72.85% | 87.27% |
| drizzle-team/drizzle-orm | installed | 189,060 | 68.48% | 58.85% | 68.48% |
| TanStack/query | installed | 148,294 | 89.96% | 72.3% | 89.96% |
| mui/material-ui | installed | 479,965 | 86.98% | 80.36% | 86.98% |
| radix-ui/primitives | installed | 45,150 | 92.31% | 76.96% | 92.31% |
| floating-ui/floating-ui | installed | 23,852 | 74.04% | 61.59% | 74.04% |
| date-fns/date-fns | installed | 55,012 | 98.24% | 90% | 98.24% |
| effect-ts/effect | installed | 752,671 | 95.36% | 86.33% | 95.36% |
| typescript-eslint/typescript-eslint | installed | 63,480 | 89.98% | 80.46% | 89.98% |
| unjs/nitro | installed | 46,893 | 85.45% | 71.63% | 85.45% |
| pnpm/pnpm | installed | 18,626 | 81.92% | 81.92% | 81.92% |
| directus/directus | installed | 240,536 | 94.94% | 15.5% | 94.94% |

## Ranked buckets

Each uncovered link (unresolved, candidate set, unit-only library) is bucketed by
its stored reason. The reason is refined by the syntax at the link's site, which is
parsed from the stored file text. A link whose source line is 900+ characters is
counted as a minified bundle first, whatever its reason. All 53 buckets are in
[results.json](results.json) with per-repository counts and five sampled sites each.

| # | Bucket (language feature) | Links | % of links | Cumulative L2 | Repos |
| ---: | --- | ---: | ---: | ---: | ---: |
| 1 | checkout declaration with no graph symbol (local function value, parameter or local type) | 108,536 | 2.23% | 88.68% | 39 |
| 2 | site on a minified line (checked-in bundle) | 101,297 | 2.08% | 90.76% | 8 |
| 3 | name from a package whose declarations are not available | 85,262 | 1.75% | 92.51% | 36 |
| 4 | declaration outside the checkout whose library unit is not identified | 57,908 | 1.19% | 93.70% | 39 |
| 5 | compiler returns no symbol, on a global | 32,899 | 0.68% | 94.37% | 33 |
| 6 | member of a value typed any | 32,802 | 0.67% | 95.05% | 39 |
| 7 | compiler returns no symbol, on the result of another call (fluent chain) | 29,251 | 0.60% | 95.65% | 37 |
| 8 | candidate set already complete (union, overloads or merged declarations) | 28,097 | 0.58% | 96.22% | 38 |
| 9 | compiler returns no symbol, on a callee that is an expression (f(a)(b), obj[key](), IIFE) | 27,899 | 0.57% | 96.80% | 39 |
| 10 | library member named only by its package (mapped-type member or untyped package) | 21,966 | 0.45% | 97.25% | 37 |
| 11 | sibling workspace package used through an unbuilt entry | 20,530 | 0.42% | 97.67% | 25 |
| 12 | compiler returns no symbol, on this | 18,985 | 0.39% | 98.06% | 23 |
| 13 | member whose object producer is not verified | 18,467 | 0.38% | 98.44% | 37 |
| 14 | import of a module missing from the checkout (generated, unresolved alias or script file) | 15,507 | 0.32% | 98.76% | 36 |
| 15 | compiler returns no symbol, elsewhere | 15,077 | 0.31% | 99.07% | 35 |
| 16 | compiler returns no symbol, on a value returned by a call | 9,883 | 0.20% | 99.27% | 37 |
| 17 | unreadable or failed code | 8,404 | 0.17% | 99.44% | 3 |
| 18 | other (deno-import-unverified) | 8,039 | 0.17% | 99.61% | 9 |
| 19 | compiler returns no symbol, on a constructed instance | 4,703 | 0.10% | 99.70% | 30 |
| 20 | compiler returns no symbol, on an imported binding | 3,631 | 0.07% | 99.78% | 23 |

**Candidate sets.** 28,109 links are stored as candidate sets. In 27,866 of them,
every member is a named target (a checkout symbol, or a library unit with a
symbol). Under the link model (a call through an interface, union or merged
declaration resolves to every member) these become RESOLVED with no new analysis:
+0.57 pp, to 87.02%.

## Top 10: sites, rule, risk

1. **Checkout declaration with no graph symbol**: a call or reference to a local
   function value, a parameter, a destructured binding, a nested function or a
   local type. 108,536 links in all 39 repos.
   `pingdotgg/t3code apps/desktop/scripts/wait-for-resources.mjs:30` `resolveReady(ready)`;
   `nestjs/nest packages/core/router/sse-stream.ts:199` `source()`;
   `vitest-dev/vitest test/unit/src/in-source/add.ts:10` `expect(add(1))` (destructured).
   *Rule:* give every checkout binding the compiler resolves to a graph symbol and
   link to it. Follow to the function only when the binding has one function
   initializer and is never reassigned. *Risk:* none for the binding link, because
   it is the compiler's own symbol.
2. **Site on a minified line**: 101,297 links in 8 repos, 94% from checked-in Yarn
   releases (`.yarn/releases/yarn-*.cjs`) in Babel and Storybook.
   `puppeteer/puppeteer test/assets/modernizr.js:3`; `dexie/Dexie.js test/babel-polyfill/polyfill.min.js:2`;
   `vercel/turborepo crates/turborepo-trace-testkit/fixtures/js/nft/webpack-wrapper-strs-namespaces-large/input.js:293`.
   *Rule:* a scoring scope, not an analysis rule. The scoreboard's bundle scope
   looks for minified lines only under `dist/`, `public/libs/` and `static/`;
   applying the same line test in every folder moves these out. *Risk:* none.
3. **Name from a package whose declarations are not available**: 85,262 links in 36
   repos. Drizzle (29,510) imports `drizzle-orm` through `link:../drizzle-orm/dist`,
   a checkout folder that is not built. MUI (24,086) is checked-in Babel output
   that calls `@babel/runtime` helpers, which are not installed. Ionic (11,768) is
   nested test apps that have no install of their own.
   `drizzle-team/drizzle-orm integration-tests/tests/mysql/mysql-prefixed.test.ts:803` `int('category_id').references(…)`;
   `mui/material-ui packages/mui-icons-material/lib/SyncLockTwoTone.js:9` `_interopRequireDefault(…)`;
   `ionic-team/ionic-framework packages/react-router/test/base/src/pages/routing/Menu.tsx:11` `'ionicons/icons'`.
   *Rule:* treat a `link:`/`file:` dependency that points into the checkout as that
   checkout package, resolved through the same unbuilt-entry mapping as bucket 11.
   Otherwise name the unit from the specifier (Level 1). *Risk:* the link case
   carries the existing unbuilt-entry assumption. The unit-only case has no risk.
4. **Declaration outside the checkout whose library unit is not identified**: 57,908
   links in 39 repos. Rollup (15,308) has JS fixtures that no tsconfig includes, so
   lib globals in its default program come back unnamed.
   `rollup/rollup test/form/samples/supports-es5-shim/_expected.js:1289` `new TypeError(…)`;
   `withastro/astro packages/astro/test/fixtures/solid-component/src/components/ProxyComponent.jsx:9` `new Proxy(…)`;
   `vitest-dev/vitest .github/scripts/approve-contributor.js:54` `/…/.exec(…)`.
   *Rule:* name the unit of every declaration file the checker resolves, in every
   program, including the default one for loose files. TypeScript's bundled lib
   files are `typescript-lib`; a file under `node_modules` is named by its nearest
   `package.json`. *Risk:* low, because the declaration is the compiler's answer.
5. **Compiler returns no symbol for a global**: 32,899 links in 33 repos. Babel
   (18,832) has `expect`/`babelHelpers` in JS fixtures with no type packages.
   `pingdotgg/t3code apps/web/public/mockServiceWorker.js:16` `self.skipWaiting()`;
   `nestjs/nest packages/common/test/pipes/file/file-type.validator.spec.ts:179` `Buffer.from`;
   `babel/babel packages/babel-plugin-transform-class-static-block/test/fixtures/class-static-block/class-inferred-name/exec.js:19` `expect(…)`.
   *Rule:* none. Nothing in the program declares the name, so the environment is
   unknown and withholding is correct. *Risk:* any guess would be a wrong
   definite link.
6. **Member of a value typed `any`**: 32,802 links in 39 repos. Sources are untyped
   JS parameters, callback parameters and untyped call results.
   `pingdotgg/t3code apps/desktop/scripts/dev-electron.mjs:125` `app.once`;
   `withastro/astro scripts/cmd/prebuild.js:9` `str.replace`;
   `nestjs/nest packages/core/test/helpers/cookies/cookie-signer.spec.ts:41` `cookieSignature.unsign`.
   *Rule:* follow the value that flows into the `any` binding. A non-exported
   function's parameter takes the type passed at every checkout call site when
   they agree. A variable with one typed initializer takes that type.
   `JSON.parse` and external input stay unknown. *Risk:* moderate, because a
   missed call site gives a wrong link. Apply it only where every use is visible.
7. **No symbol on the result of another call (fluent chain)**: 29,251 links in 37
   repos (Drizzle 9,625, Babel 9,618). The head of the chain has no type, often
   for the reason in bucket 3 or 5.
   `nestjs/nest packages/microservices/test/context/rpc-context-creator.spec.ts:238` `vi.spyOn(…).mockReturnValue`;
   `excalidraw/excalidraw scripts/stats/perf.mjs:336` `.reduce(…)`;
   `vitest-dev/vitest test/browser/test/cdp.test.ts:13` `cdp().send(…)`.
   *Rule:* none of its own; it follows from fixing the head. *Risk:* none.
8. **Candidate set already complete** (union, overloads, merged declarations):
   28,097 links in 38 repos.
   `excalidraw/excalidraw packages/excalidraw/components/CommandPalette/CommandPalette.tsx:180` `window.addEventListener`;
   `nestjs/nest packages/platform-fastify/test/adapters/fastify-adapter.spec.ts:31` `Readable`;
   `withastro/astro packages/language-tools/language-server/types/astro-jsx.d.ts:715` `HTMLAttributes`.
   *Rule:* a candidate set whose members are all named counts as resolved to the
   set (27,866 links). *Risk:* none, because no new targets are added.
9. **No symbol on an expression callee**: 27,899 links in 39 repos. These are
   `f(a)(b)` (14,451), CommonJS `(0, x.default)(…)` (11,179, mostly MUI's built
   `lib/`) and `obj[key]()` (2,000).
   `nestjs/nest integration/scopes/e2e/transient-middleware.spec.ts:60` `describe.each([…])(…)`;
   `excalidraw/excalidraw packages/excalidraw/data/encode.ts:202` `new DataView(…)[method](…)`;
   `pingdotgg/t3code packages/ssh/src/errors.ts:32` `extends Data.TaggedError("…")<…>`.
   *Rule:* link the call to the declaration of the signature the checker resolves
   for it. For `(0, x.y)(…)` use the right operand. A literal-union key in
   `obj[key]()` gives a candidate set of members. *Risk:* low. A signature
   declared on a type is a type-level target, like an interface method.
10. **Library member named only by its package**: 21,966 links in 37 repos.
    `excalidraw/excalidraw packages/excalidraw/tests/pan.test.tsx:61` `fireEvent.pointerMove` (a mapped-type member);
    `nestjs/nest sample/26-queues/src/app.module.ts:14` `BullModule.registerQueue` (package not installed);
    `withastro/astro packages/astro/test/fixtures/0-css/src/components/ReactDynamic.jsx:3` `React.lazy`.
    *Rule:* a mapped-type member names the mapped type's declaration plus the key
    (`FireObject.pointerMove`). A direct member of a namespace import names that
    export. Members of a default import stay unit-only. *Risk:* low for the first
    two. The default-import case would guess the export's shape, so it is withheld.

The next three are the unbuilt sibling workspace entry (20,530: vitest, astro,
TanStack), no symbol on `this` (18,985, 95% in Rollup: mostly one 4.8 MB generated
fixture class extending an unresolved import, correctly unknown), and member whose object
producer is not verified (18,467: members reached through mapped/generic types
and JSDoc-typed JS parameters, which resolve to the declared type member like an
interface call).

Several buckets concentrate in two or three repositories (`topRepos` in the JSON).
That shows where a rule pays off, not a reason to fit it to those projects.

## Named-library special cases in `src/graph/languages/typescript`

Details with file:line are in [hard-coding.json](hard-coding.json).

- **Test frameworks.** `global-types.ts:45-160` and `extract-targets.ts:381` hold
  tables of vitest/jest/mocha globals, competing packages (chai, jasmine, qunit,
  cypress, wdio, jest-dom) and `vi`/`vitest`/`jest` call exclusions. They give up
  to 36,630 Level 2 links (`declared-builtin jest` 32,365, `mocha` 4,265). *Withhold:*
  installed declarations answer generically.
- **Missing ambient globals.** `vite/client`, `react`/`@types/react`, bun, Deno and
  Cloudflare runtime globals (`global-types.ts:105-221`). *Withhold.*
- **Bundler conventions.** tsup, tsdown, unbuild, esbuild, rollup, vite, rolldown,
  webpack, api-extractor, dts-bundle-generator, zshy and Wireit, in
  `entry-build.ts:10-380`, `entry-convention.ts:23-411`,
  `entry-convention-bundler.ts` and `workspace-entries.ts:89-323`. They feed the
  unbuilt-entry assumptions: bundler-entry 6,441, wrapped-compiler-emit 6,699,
  rollup-entry 850 and bundler-require 608 Level 2 links. Compiler-emit (1,403) and
  src-twin (16,986) do not name a tool. *Needs a generic replacement* keyed on
  package.json and tsconfig only to keep those links; otherwise they withhold.
- **Test-runner configs.** `project-shared-base.ts:67-109` reads vitest/vite/jest
  config files and the `jest` manifest block. *Withhold.*
- **Runtime standard library.** A Node globals list (`global-types-node.ts:9`),
  `module`/`url` factories (`rename-builtins.ts:8-9`) and `@types/node` as one
  unit. These are runtime facts like Rust's std; the list can come from
  `@types/node` when installed.
- **Package-manager and Deno resolution formats** (`workspace.ts:276-311`,
  `deno*.ts`). Toolchain configuration; keep.

## Reproduce

The sweep ran as several `scripts/sweep/run.mjs --local-build .` runners (the
large pins and half the installed pins in their own scratch folders). Then, on the
dev server:

```sh
node evidence/rank-ts/scan.mjs "$SWEEP_SCRATCH" "$PYM_SCRATCH/scan.json"
node evidence/rank-ts/rank.mjs "$PYM_SCRATCH/scan.json" --by cause > evidence/rank-ts/results.json
```

`--by feature`, `--by reason` and `--by both` give the other views.
