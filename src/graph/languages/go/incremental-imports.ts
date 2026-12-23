// SPDX-License-Identifier: MIT
// What a change to one file's imports changes for other files. An import
// binds a name in its own file only, so another file sees the change just
// through that file's declarations, where their facts are read with a name
// that now means something else; and through which packages the file's
// package reaches. Both are asked of the resolver's own import lookup, over
// the sources before and after the edit, so a package whose name differs
// from its path, a dependency's name read from its source, or a second
// import that may bind the name are judged as resolution judges them.
import type {
  GraphFile,
  Json,
  ProjectAnalysisContext,
  SymbolDraft,
} from "../../types.js";
import { resolutionData } from "../../doc-comment.js";
import claims from "./claims.js";
import { directoryOf } from "./gomod.js";
import type { FileFact } from "./model.js";
import { index } from "./resolve-index.js";
import { libraryImport } from "./resolve-library.js";
import { reachSet } from "./resolve-reach.js";
import { createGoResolver, type GoResolver } from "./resolve.js";
import { exported } from "./resolver-types.js";

/** A project's imports before and after an edit. */
export interface ImportSides {
  before: GoResolver;
  after: GoResolver;
}

/**
 * The resolver's file and package index, without symbols: a name's import
 * meaning needs none. (A package-level declaration of the name comes first;
 * `throughImports` never treats such a name as only an import's.)
 */
function importsOf(
  { projectId, contextFiles, otherFiles = [] }: ProjectAnalysisContext,
  files: readonly GraphFile[],
): GoResolver {
  const resolver = createGoResolver(claims.id, {
    projectId,
    files: [
      ...files,
      ...otherFiles.map(({ path, module }) => ({
        path,
        module,
        result: { status: "clean" as const, diagnostics: [], links: [] },
      })),
    ],
    contextFiles,
    symbols: [],
    links: [],
  });
  index(resolver);
  return resolver;
}

export function importSides(
  context: ProjectAnalysisContext,
  filesBefore: readonly GraphFile[],
): ImportSides {
  const { otherFiles, previousOtherFiles = otherFiles } = context;
  return {
    before: importsOf(
      {
        ...context,
        ...(previousOtherFiles && { otherFiles: previousOtherFiles }),
      },
      filesBefore,
    ),
    after: importsOf(context, context.files),
  };
}

/** What a name means as an import in a file; `bound`: an import has it. */
type Meaning = { bound: boolean; text: string };
function meaningOf(r: GoResolver, path: string, name: string): Meaning {
  const info = r.files.get(path)!;
  const entry = info.imports.get(name);
  return {
    bound: !!entry,
    text: JSON.stringify([
      entry
        ? [
            entry.path,
            entry.pkgs.map((pkg) => pkg.key),
            entry.reach.map((pkg) => pkg.key),
            !!entry.uncertain,
            entry.failed ?? null,
          ]
        : null,
      libraryImport(r, name, info) ?? null,
    ]),
  };
}

/** Every string in a declaration's facts but the kind tags (`k`). */
function collectStrings(data: unknown, into: Set<string>): void {
  if (typeof data === "string") into.add(data);
  else if (data && typeof data === "object")
    for (const [key, value] of Object.entries(data))
      if (key !== "k") collectStrings(value, into);
}

/** The names a file's declarations write whose import meaning changed. */
type ChangedNames = Map<string, { before: Meaning; after: Meaning }>;

function changedImportNames(
  { before, after }: ImportSides,
  path: string,
  facts: Iterable<unknown>,
): ChangedNames {
  const written = new Set<string>();
  for (const data of facts) collectStrings(data, written);
  const changed: ChangedNames = new Map();
  for (const name of written) {
    const sides = {
      before: meaningOf(before, path, name),
      after: meaningOf(after, path, name),
    };
    if (sides.before.text !== sides.after.text) changed.set(name, sides);
  }
  return changed;
}

/** Whether facts write a name whose import meaning changed. */
function writesChanged(data: unknown, changed: ChangedNames): boolean {
  const written = new Set<string>();
  collectStrings(data, written);
  return [...written].some((name) => changed.has(name));
}

/**
 * Facts with each changed name replaced by what it means on one side, so
 * that two sides are equal only where they mean the same. Where only an
 * import can be meant (`q.Name`: a type's qualifier, or a selector's plain
 * name that the package does not declare) the import stands for the name:
 * an import and its uses renamed together mean what they did. Anywhere else
 * the name stays beside it.
 */
function throughImports(
  data: Json,
  changed: ChangedNames,
  side: "before" | "after",
  declared: (name: string) => boolean,
): Json {
  const mean = (name: string, qualifier: boolean): Json => {
    const meaning = changed.get(name)?.[side];
    if (!meaning) return name;
    return qualifier && meaning.bound && !declared(name)
      ? { import: meaning.text }
      : { name, import: meaning.text };
  };
  const visit = (value: Json, selector: boolean): Json => {
    if (typeof value === "string") return mean(value, false);
    if (!value || typeof value !== "object") return value;
    if (Array.isArray(value)) return value.map((item) => visit(item, false));
    const plain = value.k === "name" && selector;
    return Object.fromEntries(
      Object.entries(value).map(([key, item]) => {
        if (key === "k") return [key, item];
        if (typeof item === "string" && (key === "q" || (plain && key === "n")))
          return [key, mean(item, true)];
        return [key, visit(item, value.k === "sel" && key === "x")];
      }),
    );
  };
  return visit(data, false);
}

/**
 * Whether the packages a changed file's package reaches changed in a way a
 * decision elsewhere may read. Reach is asked only of an unexported name of
 * the reached package (`mayReach`): one its interfaces require, or one its
 * own files select on a type of the reaching package, which they can name
 * only by reaching that package themselves.
 */
export function reachMayMatter(
  { before, after }: ImportSides,
  path: string,
  files: readonly GraphFile[],
): boolean {
  const from = (after.files.get(path) ?? before.files.get(path))?.pkg?.key;
  // A file of no known package adds nothing to any package's reach.
  if (from === undefined) return false;
  const earlier = reachSet(before, from);
  const later = reachSet(after, from);
  const moved = new Set([
    ...[...earlier].filter((key) => !later.has(key)),
    ...[...later].filter((key) => !earlier.has(key)),
  ]);
  if (!moved.size) return false;
  for (const key of moved)
    if (reachSet(before, key).has(from) || reachSet(after, key).has(from))
      return true;
  const hidden = (symbol: SymbolDraft) =>
    symbol.kind === "method" &&
    !exported(symbol.name) &&
    (symbol.data as { owner?: unknown } | undefined)?.owner !== undefined;
  return files.some((file) => {
    const key = after.files.get(file.path)?.pkg?.key;
    return (
      key !== undefined && moved.has(key) && file.result.symbols.some(hidden)
    );
  });
}

/** What an edit of a file's imports, and of nothing else in its frame, does. */
export interface ImportEdit {
  /**
   * Its dot imports changed: they put names in the file block, where any
   * unqualified name may now be read, so every declaration may change.
   */
  dots: boolean;
  /** A declaration's facts as they were meant, and as they now are. */
  before: (data: Json) => Json;
  after: (data: Json) => Json;
}

const dotImports = (file: GraphFile): string =>
  JSON.stringify(
    (file.result.data as unknown as { go: FileFact }).go.imports
      .filter((item) => item.alias === ".")
      .map((item) => item.path),
  );

/**
 * What an import edit changes, or undefined for the full pass. An embed is
 * read by other files without naming its owner (method sets, through
 * `embedsBySource`): the full pass where one reads a changed import, or
 * where there is any and the dot imports change; and where the packages
 * reached change in a way a decision in another package may read.
 */
export function importEdit(
  sides: ImportSides,
  old: GraphFile,
  file: GraphFile,
  files: readonly GraphFile[],
): ImportEdit | undefined {
  const dots = dotImports(old) !== dotImports(file);
  const both = [old.result, file.result];
  const embeds = both
    .flatMap((result) => result.links)
    .filter((link) => link.kind === "embeds")
    .map((link) => (link.data as { t?: Json } | undefined)?.t);
  const changed = changedImportNames(sides, file.path, [
    ...both.flatMap((result) =>
      result.symbols.map((symbol) => resolutionData(symbol.data)),
    ),
    ...embeds,
  ]);
  if (
    embeds.some((embed) => dots || writesChanged(embed, changed)) ||
    reachMayMatter(sides, file.path, files)
  )
    return undefined;
  const directory = directoryOf(file.path);
  const declared = new Set(
    [old, ...files]
      .filter((item) => directoryOf(item.path) === directory)
      .flatMap((item) => item.result.symbols)
      .filter((symbol) => !["field", "method"].includes(symbol.kind))
      .map((symbol) => symbol.name),
  );
  const meant = (side: "before" | "after") => (data: Json) =>
    throughImports(data, changed, side, (name) => declared.has(name));
  return { dots, before: meant("before"), after: meant("after") };
}
