// SPDX-License-Identifier: MIT
// Where each module name leads, worked out once for all programs of a
// process. Programs ask for the same names in the same files again and again;
// what a name leads to rests on the snapshot, which does not change, and on
// what is in the key here:
// - the file, whose folder and package.json files the lookup starts from;
// - the name, and how the file loads it (`import` or `require`);
// - the options that the lookup reads.
import type ts from "typescript";
import { count } from "../../work.js";
import type { UnbuiltEntry } from "./workspace-entries.js";

/**
 * Options that TypeScript 5.9 does not read to resolve a module name
 * (`src/compiler/moduleNameResolver.ts`; it reads `types` for a config's type
 * packages only), nor this module's own resolvers.
 * Any option not named here is part of the key.
 */
const NOT_READ = new Set([
  // What is written out, and how a build goes.
  ...["assumeChangesOnlyAffectDirectDependencies", "declaration"],
  ...["declarationMap", "downlevelIteration", "emitBOM"],
  ...["emitDeclarationOnly", "emitDecoratorMetadata", "importHelpers"],
  ...["incremental", "inlineSourceMap", "inlineSources", "mapRoot"],
  ...["newLine", "noEmit", "noEmitHelpers", "noEmitOnError", "outFile"],
  ...["plugins", "preserveConstEnums", "pretty", "removeComments"],
  ...["sourceMap", "sourceRoot", "stripInternal", "tsBuildInfoFile"],
  // What the checker makes of a file once it is found.
  ...["allowSyntheticDefaultImports", "allowUmdGlobalAccess"],
  ...["allowUnreachableCode", "allowUnusedLabels", "alwaysStrict"],
  ...["erasableSyntaxOnly", "esModuleInterop", "exactOptionalPropertyTypes"],
  ...["experimentalDecorators", "forceConsistentCasingInFileNames"],
  ...["isolatedDeclarations", "isolatedModules", "jsx", "jsxFactory"],
  ...["jsxFragmentFactory", "jsxImportSource", "lib", "libReplacement"],
  ...["noErrorTruncation", "noFallthroughCasesInSwitch", "noImplicitAny"],
  ...["noImplicitOverride", "noImplicitReturns", "noImplicitThis", "noLib"],
  ...["noPropertyAccessFromIndexSignature", "noUncheckedIndexedAccess"],
  ...["noUncheckedSideEffectImports", "noUnusedLocals"],
  ...["noUnusedParameters", "reactNamespace", "skipDefaultLibCheck"],
  ...["skipLibCheck", "strict", "strictBindCallApply"],
  ...["strictBuiltinIteratorReturn", "strictFunctionTypes"],
  ...["strictNullChecks", "strictPropertyInitialization", "types"],
  ...["useDefineForClassFields", "useUnknownInCatchVariables"],
]);
/** Read in one place only, where a file asks for its own package, by its name
 * or by `#name` (`tryLoadInputFileForPath`): they lead its output to its
 * source. */
const FOR_OWN_PACKAGE = new Set([
  ...["composite", "configFile", "configFilePath", "declarationDir"],
  ...["outDir", "rootDir"],
]);

type Answer = ts.ResolvedModuleWithFailedLookupLocations & {
  readonly failedLookupLocations?: readonly string[];
};
interface Known {
  readonly answer: Answer;
  /** The entry not built that it was led by, if it was. */
  readonly note: UnbuiltEntry | undefined;
}
type ByName = Map<string, Known>;
type ByFile = Map<string, ByName>;
/** Answers by the options read, the file, and the name with its mode. */
export interface KnownNames {
  readonly byOptions: Map<string, ByFile>;
  readonly keys: WeakMap<ts.CompilerOptions, { every: string; own: string }>;
  /** Answers, and the paths they tried. */
  held: number;
}
export const knownNames = (): KnownNames => ({
  byOptions: new Map(),
  keys: new WeakMap(),
  held: 0,
});
/** The most that is kept, answers and the paths they tried: then all are let
 * go, and found again. (1,020 projects held 67,000 answers and 979,000 paths
 * in the process that had most.) */
const MOST_HELD = 2_000_000;

function keysOf(known: KnownNames, options: ts.CompilerOptions) {
  let keys = known.keys.get(options);
  if (!keys) {
    const given = Object.entries(options)
      .filter(([, value]) => value !== undefined)
      .sort(([a], [b]) => (a < b ? -1 : 1));
    const text = (kept: typeof given) =>
      JSON.stringify(
        kept.map(([name, value]) =>
          // A parsed config: which one it is, not all that it holds.
          name === "configFile"
            ? [name, (value as { fileName?: string }).fileName]
            : [name, value],
        ),
      );
    const every = text(
      given.filter(
        ([name]) =>
          !NOT_READ.has(name) &&
          !FOR_OWN_PACKAGE.has(name) &&
          (name !== "pathsBasePath" || options.paths !== undefined),
      ),
    );
    keys = {
      every,
      own: every + text(given.filter(([name]) => FOR_OWN_PACKAGE.has(name))),
    };
    known.keys.set(options, keys);
  }
  return keys;
}

/** One name that a file asks for. */
export interface Asked {
  readonly options: ts.CompilerOptions;
  /** What else of the project the answer rests on. */
  readonly project: string;
  readonly file: string;
  readonly name: string;
  readonly modes: string;
  readonly ofOwnPackage: boolean;
}
/** The known answer, or `ask`'s, kept. */
export function knownName(
  known: KnownNames,
  asked: Asked,
  ask: () => Known,
): Known {
  const { every, own } = keysOf(known, asked.options);
  const settings = asked.project + (asked.ofOwnPackage ? own : every);
  const name = `${asked.modes} ${asked.name}`;
  const there = known.byOptions.get(settings)?.get(asked.file)?.get(name);
  if (there) return there;
  count("typescript.namesLed");
  const found = ask();
  if (known.held >= MOST_HELD) {
    known.byOptions.clear();
    known.held = 0;
  }
  let files = known.byOptions.get(settings);
  if (!files) known.byOptions.set(settings, (files = new Map() as ByFile));
  let names = files.get(asked.file);
  if (!names) files.set(asked.file, (names = new Map() as ByName));
  names.set(name, found);
  known.held += 1 + (found.answer.failedLookupLocations?.length ?? 0);
  return found;
}
