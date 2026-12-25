// SPDX-License-Identifier: MIT
import { LOCAL_CALLS } from "../../link-kinds.js";
import { posix } from "node:path";
import type {
  AddedLink,
  GraphLink,
  GraphSymbol,
  LinkResolution,
  ProjectAnalysisContext,
  ResolutionContext,
  ResolutionResult,
} from "../../types.js";
import { count, linkCheckProgress, stageSync } from "../../work.js";
import {
  type GoProjectLayout,
  type LibraryOrigin,
  readLayout,
} from "./gomod.js";
import type { Formula } from "./constraints.js";
import {
  isOpenReason,
  unresolvedReason,
  type UnresolvedReason,
} from "./unresolved-reason.js";
import type { FailedRead } from "./dependency-cache.js";
import type { PackageName } from "./dependency-names.js";
import type { DependencyReader, DependencySource } from "./dependency-table.js";
import {
  AMBIGUOUS_IMPORT,
  CANDIDATE_LIMIT,
  type Decision,
  type OpenReason,
  UNRESOLVED,
} from "./decision.js";
import { type CauseLookups, involvedCause } from "./failure-cause.js";
import type { Overflow } from "./link-notes.js";
import {
  type FileInfo,
  type Pkg,
  type Selection,
  type TypeValue,
  unique,
  type View,
} from "./resolver-types.js";
import {
  createToolchainRoute,
  toolchainDecide,
  toolchainImplementsLinks,
  toolchainLibraryNote,
  type ToolchainNote,
  type ToolchainRoute,
} from "./toolchain-route.js";
import {
  buildTogetherOrdinary,
  calledVariants,
  eachVariantReachable,
} from "./resolve-build.js";
import { denote, select } from "./resolve-denote.js";
import {
  applyImplements,
  decideImplements,
  implementsKeyParts,
  type ImplementsDecisions,
} from "./resolve-implements.js";
import { compareText, indexFolders, push2 } from "./resolve-index.js";
import { indexOrKept } from "./resolve-index-kept.js";
import {
  dependencyName,
  type LibraryBinding,
  libraryMember,
  libraryOf,
  toolchainLibrary,
} from "./resolve-library.js";
import { declaredTypes, resolveLink } from "./resolve-links.js";
import {
  createFileMemo,
  type FileMemo,
  type HopBudget,
  type Kept,
  memoClearShared,
  memoNextFile,
} from "./resolve-memo.js";
import {
  type ImportTargets,
  lookupName,
  lossy,
  pkgOf,
} from "./resolve-scope.js";
import { stdMemberTarget } from "./resolve-std.js";
import { typeFromRef } from "./resolve-typeof.js";

export type { ImplementsDecisions } from "./resolve-implements.js";

/**
 * C-67 test seam: resolve the links in reverse order, or forget the lookups
 * the implements pass made before resolving links. Neither may change any
 * answer; the tests compare whole stores.
 */
export const lookupProbe: {
  reverse?: boolean;
  forget?: boolean;
  /** C-73: compare eviction with the unbounded reference, or a tiny cache. */
  selectionCapacity?: number;
} = {};
/** Retained answers, not a lookup budget: an evicted selection is recomputed. */
const SELECTION_CACHE_CAPACITY = 65_536;

/** What an `embeds` link says of the type that embeds. */
export interface Embed {
  file: string;
  range: GraphLink["range"];
  data?: GraphLink["data"] | undefined;
}
/**
 * One Go module's resolution: the indexed facts, the lookup memos and the
 * hop budget (`HopBudget`, resolve-memo.ts). The run over every link is
 * `finishGoResolver`; the lookups themselves are plain functions over this
 * record in the `resolve-*.ts` files beside this one.
 */
export interface GoResolver extends HopBudget {
  readonly moduleId: string;
  /** The context's files, symbols and links in one fixed order (`ordered`). */
  readonly context: ResolutionContext;
  /**
   * Only to name an open set's reasons: resolve as if no file were lossy
   * (failed files' directories are not treated as holding unseen ones).
   */
  readonly ignoreLossy: boolean;
  /** Links whose candidate sets exceeded their cap: unresolved, never truncated. */
  readonly overflow: Map<string, Overflow>;
  /** Calls whose builtin name is not shadowed by a package-level declaration. */
  readonly builtins: Set<string>;
  /** Unresolved links whose possible targets are not a complete target set, and why. */
  readonly open: Map<string, OpenReason[]>;
  /** The project targets those links may have (would-be targets, never links). */
  readonly wouldBe: Map<string, string[]>;
  /** Links that failed because the code they need is in failed files. */
  readonly invalid: Map<string, string[]>;
  /** Members selected on a library-typed value whose owner is unproven (C-14). */
  readonly libraryMembers: Set<string>;
  /** Calls without a target or another note, and why (unresolved-reason.ts). */
  readonly unresolved: Map<string, UnresolvedReason>;
  /** Calls of a func literal their target function returned. */
  readonly closures: Set<string>;
  /** Links the toolchain route decided (W3-L), for the link notes. */
  readonly toolchain: Map<string, ToolchainNote>;
  /** Failed files by directory (a file that cannot be read is not valid code). */
  failedFiles: Map<string, { path: string; test: boolean }[]>;
  layout: GoProjectLayout;
  files: Map<string, FileInfo>;
  pkgs: Map<string, Pkg>;
  symbolsById: Map<string, GraphSymbol>;
  /** Function-local and anonymous types by file and identity. */
  localTypes: Map<string, GraphSymbol>;
  /**
   * Packages with a declaration-lossy file (layer 1, see W2-B.md): unseen
   * declarations may exist in them.
   */
  lossyPackages: Set<string>;
  /** Placeholders for directories whose every file failed (reach only). */
  failedOnly: Map<string, Pkg>;
  byFileKey: Map<string, GraphSymbol>;
  decls: Map<string, Map<string, GraphSymbol[]>>;
  members: Map<string, GraphSymbol[]>;
  methodsByName: Map<string, GraphSymbol[]>;
  memberMethodNames: Map<string, Set<string>>;
  embedsBySource: Map<string, Embed[]>;
  implementers: Map<string, GraphSymbol[]>;
  /** Proven implementers plus types not refuted (an external embedded type might supply a method). */
  possible: Map<string, GraphSymbol[]>;
  /** Interfaces whose method set is fully known, so their implementer list is complete. */
  complete: Set<string>;
  memo: FileMemo<Kept<TypeValue>>;
  /** C-67: the type of a value, field or constant symbol, by id. */
  values: FileMemo<Kept<TypeValue>>;
  /** Directories with a `vendor/` directory holding captured files (C-14). */
  vendorRoots: Set<string>;
  /** Directories holding captured files (C-14: test-data package trees). */
  fileDirectories: Set<string>;
  /** Packages with a method on an alias receiver that could not be followed. */
  uncertainMethodSets: Set<string>;
  /** Aliases being followed: a cycle (`type A = B; type B = A`) is unknown. */
  aliasesFollowed: Set<string>;
  ownMethodsIndex?: Map<string, GraphSymbol[]>;
  // Answers kept by the lookups (see the functions that fill them).
  directives: Map<string, string | undefined>;
  stdPackages: Map<string, string | null>;
  originMemo: Map<string, LibraryOrigin | null>;
  /** Dependency package names read from the module cache, by import path. */
  dependencyNames: Map<string, PackageName | undefined>;
  /** go.sum hashes, and the module cache (read lazily). */
  dependencySums?: { cache: string | undefined; sums: Map<string, string> };
  /** Import qualifiers in the file whose links are being resolved. */
  libraryBindings: Map<string, LibraryBinding | undefined>;
  /** Dependency packages' APIs from their own source (dependency-table.ts). */
  dependencies: DependencyReader;
  importMemo: Map<string, ImportTargets>;
  buildableMemo: Map<string, boolean>;
  /** Which of several variants a call can reach, by their constraints' numbers. */
  variantMemo: Map<string, boolean[] | undefined>;
  constraints: Map<string, Formula | undefined>;
  /** A number per distinct constraint, by file and by its text (`constraintId`). */
  constraintIds: { byFile: Map<string, number>; byText: Map<string, number> };
  /** Whether files build together, by their constraints' numbers. */
  buildMemo: Map<string, boolean | undefined>;
  reachSets: Map<string, Set<string>>;
  views: FileMemo<Kept<View>>;
  hiddenMemo: FileMemo<boolean>;
  /** Types that may carry unexported methods out of the project (`hiddenCarrier`). */
  carriers: {
    all?: { type: GraphSymbol; only: string | undefined }[];
    byPackage: Map<string, GraphSymbol[]>;
  };
  externalMemo: FileMemo<boolean>;
  selections: FileMemo<Selection>;
  decisionFile?: string;
  /** The opt-in toolchain route's decisions over this build's symbols (W3-L). */
  readonly toolchainRoute: ToolchainRoute;
  /** The project without lossy packages (`shadow`), made on first use. */
  shadowResolver?: GoResolver;
}

export function createGoResolver(
  moduleId: string,
  context: ResolutionContext,
  ignoreLossy = false,
  source?: DependencySource,
): GoResolver {
  // One fixed order, whatever order the store supplies. (C-67: lookup
  // answers no longer depend on the order; this keeps the output's.)
  const fixed = ordered(context);
  const symbolsById = new Map<string, GraphSymbol>();
  const layout = readLayout(context.contextFiles);
  const vendorRoots = new Set<string>();
  const r: GoResolver = {
    moduleId,
    context: fixed,
    ignoreLossy,
    overflow: new Map(),
    builtins: new Set(),
    open: new Map(),
    wouldBe: new Map(),
    invalid: new Map(),
    libraryMembers: new Set(),
    unresolved: new Map(),
    closures: new Set(),
    toolchain: new Map(),
    failedFiles: new Map(),
    layout,
    files: new Map(),
    pkgs: new Map(),
    symbolsById,
    localTypes: new Map(),
    lossyPackages: new Set(),
    failedOnly: new Map(),
    byFileKey: new Map(),
    decls: new Map(),
    members: new Map(),
    methodsByName: new Map(),
    memberMethodNames: new Map(),
    embedsBySource: new Map(),
    implementers: new Map(),
    possible: new Map(),
    complete: new Set(),
    memo: createFileMemo(),
    values: createFileMemo(),
    vendorRoots,
    fileDirectories: new Set(),
    uncertainMethodSets: new Set(),
    aliasesFollowed: new Set(),
    directives: new Map(),
    stdPackages: new Map(),
    originMemo: new Map(),
    dependencyNames: new Map(),
    libraryBindings: new Map(),
    importMemo: new Map(),
    buildableMemo: new Map(),
    variantMemo: new Map(),
    constraints: new Map(),
    constraintIds: { byFile: new Map(), byText: new Map() },
    buildMemo: new Map(),
    reachSets: new Map(),
    views: createFileMemo(),
    hiddenMemo: createFileMemo(),
    carriers: { byPackage: new Map() },
    externalMemo: createFileMemo(),
    inProgress: new Set(),
    cutoffs: 0,
    peak: 0,
    selections: createFileMemo(
      lookupProbe.selectionCapacity ?? SELECTION_CACHE_CAPACITY,
    ),
    toolchainRoute: createToolchainRoute(symbolsById, fixed.files, moduleId),
    dependencies: {
      layout,
      vendored: (directory) => vendorRoots.has(directory),
      contextFiles: context.contextFiles,
      ...(source ? { parse: source.parse } : {}),
      ...(source?.readsFolder ? { readsFolder: source.readsFolder } : {}),
      unreadable: source?.unreadable ?? new Map<string, FailedRead>(),
      absent: source?.absent ?? new Set<string>(),
      packages: new Map(),
      packageName: (origin, path) => dependencyName(r, origin, path),
    },
  };
  return r;
}

function beginDecisionFile(r: GoResolver, path: string): void {
  if (path === r.decisionFile) return;
  r.decisionFile = path;
  r.libraryBindings.clear();
  for (const memo of [
    r.memo,
    r.values,
    r.views,
    r.selections,
    r.hiddenMemo,
    r.externalMemo,
  ])
    memoNextFile(memo);
}

/** What is known before any link is decided: the index, and what implements
 * what. The files whose links are decided may grow after it. */
export const startGoResolver = (r: GoResolver): ImplementsDecisions =>
  stageSync("go.globalIndex", () => {
    indexFolders(r);
    const parts = implementsKeyParts(r);
    indexOrKept(r, parts.key);
    return decideImplements(r, parts);
  });
export function finishGoResolver(
  r: GoResolver,
  decisions: ImplementsDecisions,
  linkProgress?: ProjectAnalysisContext["linkProgress"],
): ResolutionResult {
  const added: AddedLink[] = [];
  useImplements(r, decisions, added);
  const scope = r.context.resolutionFiles;
  toolchainImplementsLinks(r.toolchainRoute, added, scope);
  for (const pkg of r.pkgs.values())
    if (pkg.symbol && (!scope || scope.has(pkg.symbol.file)))
      for (const path of pkg.files) {
        const file = r.byFileKey.get(`${path}\u0000file`);
        if (file)
          added.push({
            key: `contains:package:${pkg.name}:${path}`,
            file: pkg.symbol.file,
            sourceId: pkg.symbol.id,
            kind: "contains",
            targetName: posix.basename(path),
            range: pkg.symbol.range,
            targetId: file.id,
          });
      }
  const resolutions: LinkResolution[] = [];
  const links = lookupProbe.reverse
    ? [...r.context.links].reverse()
    : r.context.links;
  const report = linkCheckProgress(links.length, linkProgress);
  let checked = 0;
  for (const link of links) {
    report?.(checked++);
    beginDecisionFile(r, link.file);
    const name = link.data as { builtinName?: boolean } | undefined;
    let decision: Decision;
    try {
      if (
        name?.builtinName &&
        lookupName(r, link.targetName, link.file).e === "none"
      )
        r.builtins.add(link.id);
      decision = resolveLink(r, link);
    } catch {
      // Never let one link fail the project: an unexpected failure (for
      // example on pathological input) leaves that link unresolved.
      decision = UNRESOLVED;
    }
    const source = decision;
    // The opt-in toolchain route decides where it has a fact (W3-L).
    const decided = toolchainDecide(r.toolchainRoute, link, decision);
    if (decided) {
      decision = decided;
      r.closures.delete(link.id);
      r.toolchain.set(link.id, {
        upgrade: decided.toolchain!,
        from: decided.from!,
        ...(decided.sourceOnly ? { sourceOnly: decided.sourceOnly } : {}),
      });
    }
    // A target outside the checkout (C-14), only where there is no
    // checkout target, candidate set or failure: the toolchain's selection
    // when it has one, else what the source proves.
    if (!decision.invalid?.length && !decision.ids.length) {
      let library: ReturnType<typeof libraryOf>;
      let fromToolchain = false;
      try {
        library = toolchainLibrary(r, link);
        fromToolchain = !!library;
        library ??= libraryOf(r, link);
        if (!library && (link.kind === "calls" || link.kind === "references"))
          library = stdMemberTarget(r, link);
      } catch {
        library = undefined;
      }
      if (library) {
        if (fromToolchain)
          r.toolchain.set(
            link.id,
            toolchainLibraryNote(r.toolchainRoute, source),
          );
        if (typeof library === "string") r.open.set(link.id, [library]);
        else resolutions.push({ linkId: link.id, library });
        continue;
      }
    }
    const { ids, definite, limit = CANDIDATE_LIMIT, open, dispatch } = decision;
    let member: ReturnType<typeof libraryMember>;
    let distinct = unique(ids).sort();
    // Build-constraint variants of one declaration: only those that are the
    // declaration in some build of the referencing file are its targets
    // (before the cap), and of those, the ones in an ordinary build of it
    // (a real port) when there are any.
    const variants = distinct.length > 1 && buildAlternatives(r, distinct);
    let verifiedVariants = false;
    if (variants) {
      const members = distinct.map((id) => r.symbolsById.get(id)!);
      const covered = calledVariants(r, members, link.file);
      const reached = covered ?? members;
      const ordinary = reached.filter(
        (symbol) => buildTogetherOrdinary(r, link.file, symbol.file) !== false,
      );
      // The cap protects uncertain lookups. Keep a larger set only with
      // full coverage and a build witnessing each target on its own.
      verifiedVariants =
        ordinary.length > limit &&
        !!covered &&
        definite &&
        !dispatch &&
        !decision.unseen &&
        !openReasons(r, link, distinct, open).length &&
        eachVariantReachable(r, link.file, members, ordinary);
      distinct = (ordinary.length ? ordinary : reached)
        .map((symbol) => symbol.id)
        .sort();
    }
    // Backstop: a link about to be emitted as not resolved (anything but a
    // definite target or an interface-dispatch set over known types) fails
    // when any type its source mentions needs a failed file.
    if (
      !decision.toolchain &&
      !decision.invalid?.length &&
      !((decision.dispatch || decision.all) && distinct.length) &&
      !(distinct.length === 1 && (definite || variants)) &&
      r.failedFiles.size
    ) {
      let cause: string[];
      try {
        cause = failedFileCause(r, link);
      } catch {
        cause = [];
      }
      if (cause.length) {
        r.invalid.set(link.id, cause);
        continue;
      }
    }
    if (decision.invalid?.length) {
      r.invalid.set(link.id, decision.invalid);
      continue;
    }
    if (distinct.length === 1 && (definite || variants))
      resolutions.push({ linkId: link.id, targetId: distinct[0]! });
    else if (verifiedVariants)
      resolutions.push({ linkId: link.id, candidateIds: distinct });
    else if (distinct.length > 1 && distinct.length <= limit) {
      // A verified implementer set (toolchain) carries only its own reasons.
      const reasons = decision.toolchain
        ? [...(open ?? [])]
        : openReasons(r, link, distinct, open);
      if (!decision.toolchain) {
        // Interface dispatch is always open: membership is unverified.
        if (dispatch && !reasons.includes("structural-match-unverified"))
          reasons.push("structural-match-unverified");
        if (decision.unseen && !reasons.includes("declarations-may-be-unseen"))
          reasons.push("declarations-may-be-unseen");
      }
      // The complete target set (build-constraint alternatives of one
      // declaration) resolves to all of its members. Any other set may
      // omit the true target, or holds targets no build uses: unresolved,
      // with its reasons.
      if (!reasons.length && !decision.all && !buildAlternatives(r, distinct))
        reasons.push("several-possible-targets");
      if (reasons.length) {
        r.open.set(link.id, reasons);
        r.wouldBe.set(link.id, distinct);
      } else resolutions.push({ linkId: link.id, candidateIds: distinct });
    } else if (distinct.length > limit)
      // Too many to list: unresolved with the name kept; a cut list could omit the target.
      r.overflow.set(link.id, { candidates: distinct.length, cap: limit });
    else if (decision.unseen)
      // A dispatch with no valid member: unresolved, its members may be unseen.
      r.open.set(link.id, ["declarations-may-be-unseen"]);
    else if (decision === AMBIGUOUS_IMPORT)
      // Several modules provide the package: unresolved, with the reason.
      r.open.set(link.id, ["import-destination-uncertain"]);
    else if (!distinct.length && (member = libraryMember(r, link)))
      if (member === "not-downloaded")
        r.open.set(link.id, ["dependency-not-downloaded"]);
      else r.libraryMembers.add(link.id);
    else if (link.kind === "calls" || link.kind === LOCAL_CALLS) {
      const reason = unresolvedReason(r, link);
      if (reason === "library-member-unproven") r.libraryMembers.add(link.id);
      else if (isOpenReason(reason)) r.open.set(link.id, [reason]);
      else r.unresolved.set(link.id, reason);
    }
  }
  report?.(checked);
  return { resolutions, links: added };
}

/**
 * Whether every member is the same declaration (kind and identity) of one
 * package, each in its own file. Go forbids declaring a name twice in a
 * package's build, so such files never build together: each member is the
 * target in the configurations that build its file (build constraints).
 */
function buildAlternatives(r: GoResolver, ids: string[]): boolean {
  const first = r.symbolsById.get(ids[0] ?? "");
  const pkg = first && pkgOf(r, first);
  if (!first || !pkg) return false;
  const files = new Set<string>();
  // One at a time: a name-only set can hold every method of a common name.
  for (const id of ids) {
    const member = r.symbolsById.get(id);
    const other = member && pkgOf(r, member);
    if (
      !member ||
      !other ||
      other.directory !== pkg.directory ||
      other.name !== pkg.name ||
      member.kind !== first.kind ||
      member.identity !== first.identity ||
      files.has(member.file)
    )
      return false;
    files.add(member.file);
  }
  return true;
}

/**
 * Why a set is open, truthfully. `declarations-may-be-unseen` (layer 1) when a
 * member is in a lossy package, or when the set would not be open with no file
 * lossy; `external-implementers-possible` only when
 * it is open even then.
 */
function openReasons(
  r: GoResolver,
  link: GraphLink,
  ids: string[],
  open: OpenReason[] | undefined,
): OpenReason[] {
  const unseen = "declarations-may-be-unseen" as const;
  const external = "external-implementers-possible" as const;
  const given = open ?? [];
  if (!r.lossyPackages.size) return [...given];
  const lossyMember = ids.some((id) => {
    const symbol = r.symbolsById.get(id);
    return !!symbol && lossy(r, pkgOf(r, symbol));
  });
  // Open for outside implementers only if it still is without the lossy
  // files (the dispatch label "structural only" counts as not).
  if (
    given.includes(external) &&
    !resolveLink(shadow(r, link.file), link).open?.includes(external)
  )
    return unique([unseen, ...given.filter((reason) => reason !== external)]);
  return unique(lossyMember ? [...given, unseen] : given);
}

/** The project without lossy packages (only to name reasons). */
function shadow(r: GoResolver, path: string): GoResolver {
  if (!r.shadowResolver) {
    count("go.shadowResolvers");
    r.shadowResolver = createGoResolver(
      r.moduleId,
      r.context,
      true,
      r.dependencies.parse && {
        parse: r.dependencies.parse,
        readsFolder: r.dependencies.readsFolder,
        unreadable: r.dependencies.unreadable,
        absent: r.dependencies.absent,
      },
    );
    useImplements(r.shadowResolver, startGoResolver(r.shadowResolver), []);
  }
  beginDecisionFile(r.shadowResolver, path);
  return r.shadowResolver;
}

function useImplements(
  r: GoResolver,
  decisions: ImplementsDecisions,
  added: AddedLink[],
): void {
  applyImplements(r, decisions, added);
  if (lookupProbe.forget)
    for (const memo of [
      r.memo,
      r.values,
      r.views,
      r.selections,
      r.hiddenMemo,
      r.externalMemo,
    ])
      memoClearShared(memo);
}

/** The failed files a link certainly depends on (see `involvedCause`). */
function failedFileCause(r: GoResolver, link: GraphLink): string[] {
  // The lookups the failed-file backstop asks.
  const lookups: CauseLookups = {
    typeFromRef: (ref, from, depth) => typeFromRef(r, ref, from, depth),
    declaredTypes: (ref, from) => declaredTypes(r, ref, from),
    lookupName: (name, from) => lookupName(r, name, from),
    denote: (desc, from, depth) => denote(r, desc, from, depth),
    select: (desc, from, depth, fields) => select(r, desc, from, depth, fields),
    embedsBySource: r.embedsBySource,
  };
  return involvedCause(lookups, link);
}

/** Store rows can arrive in ID order. Sort paths once per file, then
 * compare positions only within that file. */
function inSourceOrder<T extends GraphSymbol | GraphLink>(
  items: readonly T[],
  name: (item: T) => string,
): T[] {
  const groups = new Map<string, T[]>();
  for (const item of items) push2(groups, item.file, item);
  const byPlace = (a: T, b: T) =>
    a.range.start - b.range.start ||
    a.range.end - b.range.end ||
    compareText(a.kind, b.kind) ||
    compareText(name(a), name(b)) ||
    compareText(a.id, b.id);
  const result = new Array<T>(items.length);
  let next = 0;
  for (const path of [...groups.keys()].sort(compareText))
    for (const item of groups.get(path)!.sort(byPlace)) result[next++] = item;
  return result;
}

/** The context's files, symbols and links in a fixed, source-based order. */
function ordered(context: ResolutionContext): ResolutionContext {
  return {
    ...context,
    files: [...context.files].sort((a, b) => compareText(a.path, b.path)),
    symbols: inSourceOrder(context.symbols, (symbol) => symbol.identity),
    links: inSourceOrder(context.links, (link) => link.targetName),
  };
}
