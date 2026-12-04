# Nitro declaration findings from independent review

The first independent review passed `e425a377` against `0855aa70`.
Its pinned checks passed all 74 sweep tests and 29 additional installer
controls. Both retained graph databases kept their checksums.
[PR #103](https://github.com/KarlLivesey/pymtheg/pull/103)

Of the 3,794 changed identities, 3,278 are the Vitest `expect` export's
`globalExpect` declaration, 264 use a qualified identity or the declaring
name of a default export, 205 lose a subpath prefix and 46 identify the
declaring package of a re-export. The reviewer used the SolidStart example's
own TypeScript config for 12 sites outside the root program.

The remaining changed identity is an inherited false definite target.
The `export type { RouteRules } from "h3/rules"` site at offset 230 in
`src/types/route-rules.ts` binds a compiler symbol with both the installed
`h3` declaration and Nitro's augmentation. The graph selects only the
checkout declaration. The neighboring `RouteRuleConfig` stays ambiguous.
This warrants an indexer regression independently of the installer change.

Of the 105 withdrawals outside Vite, the review matched 45 to whole-module
imports of an augmented module, 42 to genuinely merged named types and 13
to default imports whose compiler target is the whole CommonJS module.
Two Node built-in cases have merged declarations. Three named built-in
imports have one `@types/node` declaration while the graph keeps a wider
candidate set. The 126 Vite and 45 other unresolved whole-module imports
form a separate possible coverage improvement.
