// SPDX-License-Identifier: MIT
import { resolutionData } from "../../doc-comment.js";
import { compare } from "../../identity.js";
import type {
  GraphFile,
  Json,
  ParseResult,
  ProjectAnalysisContext,
  SymbolDraft,
} from "../../types.js";
import { count } from "../../work.js";
import {
  filesBefore,
  importersOfMoved,
  projectStands,
} from "./file-changes.js";
import { directoryOf } from "./gomod.js";
import {
  type ImportEdit,
  importEdit,
  importSides,
  type ImportSides,
  reachMayMatter,
} from "./incremental-imports.js";
import { type FileFact, TYPE_KINDS } from "./model.js";
import { receiverBase } from "./resolve-index.js";
import { exported } from "./resolver-types.js";

type Surface = { global: string; functions: string };
type GoData = { go?: FileFact; surface?: Surface; toolchain?: unknown };
const dataOf = (result: ParseResult) => result.data as GoData | undefined;
const ordinaryFunction = (symbol: SymbolDraft) =>
  symbol.kind === "function" && symbol.name !== "init";
const symbolFacts = (
  symbol: SymbolDraft,
  /** What the facts mean (`ImportEdit`), where that is not what is written. */
  meant: (data: Json) => Json = (data) => data,
): Json[] => [
  symbol.kind,
  symbol.name,
  symbol.identity,
  // Neither a note nor a token fingerprint is read by any resolution.
  meant(resolutionData(symbol.data)),
];
const embedFacts = (data: Json | undefined) => {
  const embed = data as { t?: Json; pointer?: boolean } | undefined;
  return [embed?.t, embed?.pointer];
};

/**
 * Each name's symbol facts, in source order, over the chosen symbols. The
 * package symbol is left out: analysis adds it to one stored file of a
 * package, so an edited file's new parse has none, and its name and
 * directory are in the `frame`.
 */
function symbolsByName(
  file: GraphFile,
  chosen: (symbol: SymbolDraft) => boolean,
  meant?: (data: Json) => Json,
) {
  const byName = new Map<string, Declared[]>();
  for (const symbol of file.result.symbols) {
    if (symbol.kind === "package" || !chosen(symbol)) continue;
    const group = byName.get(symbol.name) ?? [];
    group.push({ symbol, facts: JSON.stringify(symbolFacts(symbol, meant)) });
    byName.set(symbol.name, group);
  }
  return byName;
}
interface Declared {
  symbol: SymbolDraft;
  facts: string;
}

/**
 * The declarations of one name in a file that the edit changed, as they were
 * and as they are. All of them where one identity is declared twice or their
 * order changed: which is meant depends on the others then.
 */
function changedDeclarations(
  before: readonly Declared[],
  after: readonly Declared[],
): SymbolDraft[] {
  const facts = (group: readonly Declared[]) => group.map((one) => one.facts);
  if (facts(before).join() === facts(after).join()) return [];
  const missing = (from: readonly Declared[], other: ReadonlySet<string>) =>
    from.filter((one) => !other.has(one.facts));
  const changed = [
    ...missing(before, new Set(facts(after))),
    ...missing(after, new Set(facts(before))),
  ];
  const twice = [before, after].some(
    (group) =>
      new Set(group.map(({ symbol }) => symbol.identity)).size < group.length,
  );
  const all = twice || !changed.length ? [...before, ...after] : changed;
  return all.map(({ symbol }) => symbol);
}

/**
 * What the global hash covers besides the symbols themselves, apart from
 * positions: parse status, package, imports, build facts and embedding
 * (each embed named by its owner's identity rather than its position).
 */
function frame(
  result: ParseResult,
  fact: FileFact,
  /** Without the imports: a frame that differs only in them (`affectedFiles`). */
  withImports = true,
): string {
  const owners = new Map(result.symbols.map((symbol) => [symbol.key, symbol]));
  const embeds = result.links
    .filter((link) => link.kind === "embeds")
    .sort(
      (a, b) =>
        a.range.start - b.range.start ||
        a.range.end - b.range.end ||
        compare(a.targetName, b.targetName),
    );
  return JSON.stringify([
    result.status,
    fact.package,
    // Importing "C" makes the file cgo-constrained (constraints.ts): a
    // change to that is a change to the build facts, not only an import.
    withImports ? fact.imports : fact.imports.some((item) => item.path === "C"),
    fact.build,
    fact.goos,
    fact.goarch,
    fact.test,
    embeds.map((link, index) => {
      const owner = owners.get(link.sourceKey ?? "");
      return [
        owner ? [owner.kind, owner.identity] : null,
        link.targetName,
        link.range.start === embeds[index - 1]?.range.start,
        embedFacts(link.data),
      ];
    }),
  ]);
}

const methodData = (symbol: SymbolDraft) =>
  symbol.kind === "method"
    ? (symbol.data as { receiver?: string; owner?: string } | undefined)
    : undefined;

/** Changed names, each with the directories (packages) it changed in. */
type Changed = Map<string, Set<string>>;
const add = (changed: Changed, name: string, directory: string) => {
  const directories = changed.get(name);
  if (directories) directories.add(directory);
  else changed.set(name, new Set([directory]));
};

/**
 * Where a declaration's facts are read: its directory, whose package-level
 * names an unqualified name may mean, and whether a dot import may put
 * another package's names there too.
 */
type Scope = { directory: string; dotted: boolean };
const scopeOf = (file: GraphFile): Scope => ({
  directory: directoryOf(file.path),
  dotted: !!dataOf(file.result)?.go?.imports.some((item) => item.alias === "."),
});

/** Whether a name read at `scope` may be one that changed. */
const readsName = (
  changed: Changed,
  name: string,
  scope: Scope,
  qualified: boolean,
) =>
  qualified || scope.dotted
    ? changed.has(name)
    : !!changed.get(name)?.has(scope.directory);

/**
 * Could resolving a type, method set, or embedding read a changed name?
 * Only where the facts may name a package-level declaration:
 * - unqualified, a type or value of the reader's own package (Go's package
 *   scope), or of any package with a dot import;
 * - qualified (`pkg.T`, or a name selected on a plain name, which may be a
 *   package's), a name changed in any package.
 * Not a kind tag (`k`), an import's qualifier (never a declared name), or
 * a member selected on any other value (`f().Field`: a changed member
 * brings its owner type's name, which whatever yields that value reads).
 */
function reads(data: unknown, changed: Changed, scope: Scope): boolean {
  if (typeof data === "string") return readsName(changed, data, scope, false);
  if (!data || typeof data !== "object") return false;
  if (Array.isArray(data))
    return data.some((item) => reads(item, changed, scope));
  const object = data as Record<string, unknown>;
  if (object.k === "sel") {
    const plain = (object.x as { k?: unknown } | undefined)?.k === "name";
    if (
      plain &&
      typeof object.n === "string" &&
      readsName(changed, object.n, scope, true)
    )
      return true;
    return Object.entries(object).some(
      ([key, value]) =>
        key !== "k" && key !== "n" && reads(value, changed, scope),
    );
  }
  const named = typeof object.q === "string" && typeof object.n === "string";
  return Object.entries(object).some(([key, value]) => {
    if (key === "k" || (named && key === "q")) return false;
    if (named && key === "n")
      return readsName(changed, value as string, scope, object.q !== "");
    return reads(value, changed, scope);
  });
}

/**
 * Whether a declaration's facts read a changed name (`reads`), apart from
 * its notes and token fingerprints, and for a field or method apart from
 * its own owner or receiver (the type it belongs to is not read by it).
 */
function mentions(
  symbol: SymbolDraft,
  changed: Changed,
  scope: Scope,
): boolean {
  const data = resolutionData(symbol.data);
  if (!data || typeof data !== "object" || Array.isArray(data))
    return reads(data, changed, scope);
  const member = symbol.kind === "field" || symbol.kind === "method";
  return Object.entries(data).some(
    ([key, value]) =>
      !(member && (key === "owner" || key === "receiver")) &&
      reads(value, changed, scope),
  );
}

/** A field's or method's owner type (an interface method's interface). */
const ownerOf = (symbol: SymbolDraft): string | undefined => {
  if (symbol.kind !== "field" && symbol.kind !== "method") return undefined;
  const data = symbol.data as
    | { owner?: unknown; receiver?: unknown }
    | undefined;
  const owner = data?.owner ?? data?.receiver;
  return typeof owner === "string" ? owner : undefined;
};

/**
 * The type a method written on `receiver` belongs to, as the resolver
 * follows aliases (`receiverBase`), over one side of the edit.
 */
function receiverBases(files: readonly GraphFile[]) {
  const types = new Map<string, SymbolDraft[]>();
  for (const file of files)
    for (const symbol of file.result.symbols) {
      if (!TYPE_KINDS.has(symbol.kind)) continue;
      const key = `${directoryOf(file.path)}\u0000${symbol.name}`;
      types.set(key, [...(types.get(key) ?? []), symbol]);
    }
  return (directory: string, receiver: string) =>
    receiverBase(
      (name) => types.get(`${directory}\u0000${name}`) ?? [],
      receiver,
    );
}

/** Matches any of the names as a whole Go identifier. */
function spelling(names: ReadonlySet<string>): RegExp {
  const alternatives = [...names].map((name) =>
    name.replace(/[.*+?^${}()|[\]\\]/g, "\\$&"),
  );
  return new RegExp(
    `(?<![\\p{L}\\p{N}_])(?:${alternatives.join("|")})(?![\\p{L}\\p{N}_])`,
    "u",
  );
}

/** The files with all their links: an unchanged one has only its `embeds`
 * (`analysisLinkKinds`). */
export const wholeRecords = async (
  { fullRecords }: Pick<ProjectAnalysisContext, "fullRecords">,
  files: readonly GraphFile[],
): Promise<readonly GraphFile[]> =>
  fullRecords && files.length
    ? await fullRecords(files.map((file) => file.path))
    : files;

/** Whether a call in the file selects one of `names`. */
const callsOne = (file: GraphFile, names: ReadonlySet<string>): boolean =>
  file.result.links.some(
    (link) => link.kind === "calls" && selects(link.data, names),
  );
function selects(data: unknown, names: ReadonlySet<string>): boolean {
  if (!data || typeof data !== "object") return false;
  const { k, n } = data as { k?: unknown; n?: unknown };
  return (
    (k === "sel" && typeof n === "string" && names.has(n)) ||
    Object.values(data).some((value) => selects(value, names))
  );
}

/** Types declared in a package on one side of the edit only. */
function addedOrRemovedTypes(
  files: readonly GraphFile[],
  filesThen: readonly GraphFile[],
): Set<string> {
  const typesOf = (side: readonly GraphFile[]) =>
    new Set(
      side.flatMap((file) =>
        file.result.symbols
          .filter((symbol) => TYPE_KINDS.has(symbol.kind))
          .map((symbol) => `${directoryOf(file.path)}\u0000${symbol.name}`),
      ),
    );
  const after = typesOf(files);
  const before = typesOf(filesThen);
  return new Set([
    ...[...after].filter((type) => !before.has(type)),
    ...[...before].filter((type) => !after.has(type)),
  ]);
}

/**
 * What interfaces embed, on both sides of the edit. Their facts do not say
 * it, where a struct has a field for each type that it embeds.
 */
function embeddedInInterfaces(sources: readonly GraphFile[]) {
  return sources.flatMap((file) => {
    const links = file.result.links.filter((link) => link.kind === "embeds");
    if (!links.length) return [];
    const scope = scopeOf(file);
    const byKey = new Map(file.result.symbols.map((item) => [item.key, item]));
    return links.flatMap((link) => {
      const embedder = byKey.get(link.sourceKey ?? "");
      return embedder?.kind === "interface"
        ? [{ embedder, data: embedFacts(link.data), scope }]
        : [];
    });
  });
}

/**
 * Files whose notes and link decisions need rebuilding. Undefined means all.
 * Those whose types come to implement other interfaces are not among them:
 * the resolver finds them (`implementersFound`).
 * With `toolchain`, stored toolchain records are expected: the caller adds
 * every file whose toolchain facts changed.
 */
export async function affectedFiles(
  context: ProjectAnalysisContext,
  toolchain = false,
): Promise<ReadonlySet<string> | undefined> {
  const {
    files,
    previousFiles,
    changedContextFiles,
    removedFiles = [],
  } = context;
  if (
    !previousFiles ||
    changedContextFiles.length ||
    (!toolchain && files.some((file) => dataOf(file.result)?.toolchain))
  )
    return;
  const then = filesBefore(context);
  const known = new Set(then.map((file) => file.path));
  const added = files.filter((file) => !known.has(file.path));
  const dirty = new Set([...previousFiles.keys(), ...added.map((f) => f.path)]);
  const changedDirectories = new Set<string>();
  /** The declarations that the edits changed, by the names they give. */
  const seeds: { symbol: SymbolDraft; directory: string }[] = [];
  const names: Changed = new Map();
  let sides: ImportSides | undefined;
  for (const file of files) {
    const old = previousFiles.get(file.path);
    if (!old) continue;
    const before = dataOf(old.result)?.surface;
    const after = dataOf(file.result)?.surface;
    const oldFact = dataOf(old.result)?.go;
    const newFact = dataOf(file.result)?.go;
    if (
      !before ||
      !after ||
      !oldFact ||
      !newFact ||
      (!toolchain && dataOf(old.result)?.toolchain) ||
      file.path.split("/").includes("vendor")
    )
      return;
    if (before.global === after.global && before.functions === after.functions)
      continue;
    // Only ordinary functions changed, or the frame is the same and the
    // change is to named declarations: either way it is a set of names.
    // Imports are file-scoped (a dot import's names too): a frame that
    // differs only in them changes what the file's own references read (the
    // file is decided again), what its declarations that read a changed
    // import mean (their names change, below) and what its package reaches.
    const sameFrame =
      before.global === after.global ||
      frame(old.result, oldFact) === frame(file.result, newFact);
    const importsOnly =
      !sameFrame &&
      frame(old.result, oldFact, false) === frame(file.result, newFact, false);
    const chosen =
      before.global === after.global
        ? ordinaryFunction
        : sameFrame || importsOnly
          ? () => true
          : undefined;
    if (!chosen) return;
    const directory = directoryOf(file.path);
    let edit: ImportEdit | undefined;
    if (importsOnly) {
      sides ??= importSides(context, then);
      edit = importEdit(sides, old, file, files);
      if (!edit) return;
      // Any unqualified name may now be another package's.
      if (edit.dots)
        for (const symbol of [...old.result.symbols, ...file.result.symbols])
          seeds.push({ symbol, directory });
    }
    const earlier = symbolsByName(old, chosen, edit?.before);
    const later = symbolsByName(file, chosen, edit?.after);
    for (const name of new Set([...earlier.keys(), ...later.keys()]))
      for (const symbol of changedDeclarations(
        earlier.get(name) ?? [],
        later.get(name) ?? [],
      ))
        seeds.push({ symbol, directory });
    changedDirectories.add(directory);
  }
  if (context.previousOtherFiles) {
    sides ??= importSides(context, then);
    if (!projectStands(sides)) return;
    for (const file of [...added, ...removedFiles]) {
      const data = dataOf(file.result);
      // Its declarations come or go, and no name in it reaches further:
      // what it imports binds in the file alone, and what it embeds in types
      // of its own.
      if (
        !data?.surface ||
        !data.go ||
        (!toolchain && data.toolchain) ||
        file.path.split("/").includes("vendor") ||
        !(sides.after.files.get(file.path) ?? sides.before.files.get(file.path))
          ?.pkg ||
        reachMayMatter(sides, file.path, files)
      )
        return;
      const directory = directoryOf(file.path);
      for (const symbol of file.result.symbols)
        if (symbol.kind !== "package") seeds.push({ symbol, directory });
      changedDirectories.add(directory);
    }
    for (const path of importersOfMoved(sides, then, files)) dirty.add(path);
  }
  if (!changedDirectories.size) return dirty;
  // A member of a type that the edit adds or takes away is read on a value of
  // that type, whose name every declaration that yields one brings: `String`
  // of a new interface changes no other `String`. But a call on a value of no
  // known type lists every method of its name written on a type (`byName`),
  // in any package if it is exported. Nothing else is found that way.
  const oneSided = addedOrRemovedTypes(files, then);
  const calledByName = new Set<string>();
  for (const { symbol, directory } of seeds) {
    const owner = ownerOf(symbol);
    if (owner === undefined || !oneSided.has(`${directory}\u0000${owner}`))
      add(names, symbol.name, directory);
    else if (
      methodData(symbol)?.receiver !== undefined &&
      exported(symbol.name)
    )
      calledByName.add(symbol.name);
  }
  // Names declared as aliases, before or after the edit. A changed one, in a
  // package with a method written on an alias, may move methods from one type
  // to another that nothing here names: the full pass.
  const aliases: Changed = new Map();
  const sources = [...files, ...previousFiles.values(), ...removedFiles];
  for (const file of sources)
    for (const symbol of file.result.symbols)
      if (symbol.kind === "alias")
        add(aliases, symbol.name, directoryOf(file.path));
  const onAlias = (symbol: SymbolDraft, directory: string) =>
    !!aliases.get(methodData(symbol)?.receiver ?? "")?.has(directory);
  const moved = new Set(
    [...aliases].flatMap(([name, directories]) =>
      [...directories].filter((at) => names.get(name)?.has(at)),
    ),
  );
  for (const file of moved.size ? sources : []) {
    const at = directoryOf(file.path);
    if (moved.has(at) && file.result.symbols.some((item) => onAlias(item, at)))
      return;
  }
  // A declaration whose facts mention a changed name (a signature, field,
  // variable or type that reads it) changes meaning with it: its own name
  // joins, since every file that reads it spells it. Repeat until no more.
  // A changed field or method changes what selecting it on a value of its
  // owner type gives: the owner's name joins, so every declaration that
  // reads the type (and with it any value of the type) does.
  // Each declaration joins once, by itself: two members of one name (on
  // two types of a package) both bring their own owner. A method written on
  // an alias belongs to the aliased type, whose name joins too; where that
  // cannot be followed, the full pass.
  let bases: ReturnType<typeof receiverBases>[] | undefined;
  let unfollowed = false;
  const changed: { symbol: SymbolDraft; directory: string }[] = [];
  const joined = new Set<SymbolDraft>();
  const join = (symbol: SymbolDraft, directory: string) => {
    joined.add(symbol);
    changed.push({ symbol, directory });
    const owner = ownerOf(symbol);
    if (owner !== undefined) add(names, owner, directory);
    const receiver = methodData(symbol)?.receiver;
    if (receiver === undefined || !onAlias(symbol, directory)) return;
    bases ??= [receiverBases(then), receiverBases(files)];
    for (const baseOf of bases) {
      const base = baseOf(directory, receiver);
      if (base === undefined) unfollowed = true;
      else add(names, base, directory);
    }
  };
  for (const { symbol, directory } of seeds) join(symbol, directory);
  const embeds = embeddedInInterfaces(sources);
  for (let grew = true; grew; ) {
    grew = false;
    // An interface has the methods of those it embeds.
    for (const { embedder, data, scope } of embeds) {
      if (joined.has(embedder) || !reads(data, names, scope)) continue;
      add(names, embedder.name, scope.directory);
      join(embedder, scope.directory);
      grew = true;
    }
    for (const file of files) {
      const scope = scopeOf(file);
      for (const symbol of file.result.symbols) {
        if (joined.has(symbol)) continue;
        // A declaration whose name has joined already adds nothing more,
        // unless it is a member: its owner is its own.
        const known = !!names.get(symbol.name)?.has(scope.directory);
        if (known && ownerOf(symbol) === undefined) continue;
        if (!mentions(symbol, names, scope)) continue;
        add(names, symbol.name, scope.directory);
        join(symbol, scope.directory);
        grew = true;
      }
    }
  }
  if (unfollowed) return;
  // A method whose receiver cannot be told may be any type's.
  for (const { symbol } of changed) {
    const method = methodData(symbol);
    if (
      method &&
      method.owner === undefined &&
      (!method.receiver || method.receiver === "?")
    )
      return;
  }

  // What is left is read only through its name: by the files of its own
  // directory (package scope and predeclared shadowing), and by a file
  // elsewhere only where that file spells the name: any declaration whose
  // facts mention it has joined the names above.
  // No changed name: nothing elsewhere reads the change (an empty
  // alternation would match every file).
  count("go.incrementalNames", names.size);
  const spells = names.size ? spelling(new Set(names.keys())) : undefined;
  const calls = calledByName.size ? spelling(calledByName) : undefined;
  const mayCall: GraphFile[] = [];
  for (const file of files)
    if (
      changedDirectories.has(directoryOf(file.path)) ||
      spells?.test(file.text)
    )
      dirty.add(file.path);
    else if (calls?.test(file.text)) mayCall.push(file);
  for (const file of await wholeRecords(context, mayCall))
    if (callsOne(file, calledByName)) dirty.add(file.path);
  return dirty;
}
