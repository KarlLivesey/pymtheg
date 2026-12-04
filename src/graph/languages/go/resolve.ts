// SPDX-License-Identifier: MIT
import { posix } from "node:path";
import type {
  AddedLink,
  GraphLink,
  GraphSymbol,
  LibraryTarget,
  LinkResolution,
  ResolutionContext,
  ResolutionResult,
} from "../../types.js";
import { count, stageSync } from "../../work.js";
import {
  type GoProjectLayout,
  type LibraryOrigin,
  readLayout,
} from "./gomod.js";
import type { Formula } from "./constraints.js";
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
import { type ToolchainNote, ToolchainRoute } from "./toolchain-route.js";
import { denote, select } from "./resolve-denote.js";
import { implementsLinks } from "./resolve-implements.js";
import { compareText, index } from "./resolve-index.js";
import {
  libraryMember,
  libraryOf,
  toolchainLibrary,
} from "./resolve-library.js";
import { declaredTypes, resolveLink } from "./resolve-links.js";
import { FileMemo, type Kept, MAX_HOPS } from "./resolve-memo.js";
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

export function resolveGo(
  moduleId: string,
  context: ResolutionContext,
): ResolutionResult {
  return new GoResolver(moduleId, context).run();
}

export class GoResolver {
  /** Links whose candidate sets exceeded their cap: unresolved, never truncated. */
  readonly overflow = new Map<string, Overflow>();
  /** Calls whose builtin name is not shadowed by a package-level declaration. */
  readonly builtins = new Set<string>();
  /** Candidate links whose set may omit a target outside the project. */
  readonly open = new Map<string, OpenReason[]>();
  /** Links that failed because the code they need is in failed files. */
  readonly invalid = new Map<string, string[]>();
  /** Members selected on a library-typed value whose owner is unproven (C-14). */
  readonly libraryMembers = new Set<string>();
  /** Calls through a parameter, result or receiver left without a target. */
  readonly locals = new Set<string>();
  /** Links the toolchain route decided (W3-L), for the link notes. */
  readonly toolchain = new Map<string, ToolchainNote>();
  /** Failed files by directory (a file that cannot be read is not valid code). */
  failedFiles = new Map<string, { path: string; test: boolean }[]>();
  layout: GoProjectLayout;
  files = new Map<string, FileInfo>();
  pkgs = new Map<string, Pkg>();
  symbolsById = new Map<string, GraphSymbol>();
  /** Function-local and anonymous types by file and identity. */
  localTypes = new Map<string, GraphSymbol>();
  /**
   * Packages with a declaration-lossy file (layer 1, see W2-B.md): unseen
   * declarations may exist in them.
   */
  lossyPackages = new Set<string>();
  /** Placeholders for directories whose every file failed (reach only). */
  failedOnly = new Map<string, Pkg>();
  byFileKey = new Map<string, GraphSymbol>();
  decls = new Map<string, Map<string, GraphSymbol[]>>();
  members = new Map<string, GraphSymbol[]>();
  methodsByName = new Map<string, GraphSymbol[]>();
  memberMethodNames = new Map<string, Set<string>>();
  embedsBySource = new Map<
    string,
    Pick<GraphLink, "file" | "range" | "data">[]
  >();
  implementers = new Map<string, GraphSymbol[]>();
  /** Proven implementers plus types not refuted (an external embedded type might supply a method). */
  possible = new Map<string, GraphSymbol[]>();
  /** Interfaces whose method set is fully known, so their implementer list is complete. */
  complete = new Set<string>();
  memo = new FileMemo<Kept<TypeValue>>();
  /** C-67: the type of a value, field or constant symbol, by id. */
  values = new FileMemo<Kept<TypeValue>>();
  /** C-67: lookups being answered; one met again on its own route is a cycle. */
  private inProgress = new Set<string>();
  /**
   * How many answers the hop budget or a cycle has cut short. A cached
   * answer (`memo`, `values`, `views`, `selections`, `hiddenMemo`,
   * `externalMemo`) is kept only when none was cut short while computing it.
   *
   * C-67: that alone did not make an answer independent of what was looked
   * up before. An answer computed with hops to spare was reused by a lookup
   * asked deeper, which computed afresh would have been cut short, so a warm
   * cache resolved links a cold one did not (C-56 review). A kept type
   * lookup or value type now records the hops below it (`height`), and is
   * reused only where those hops fit the budget left; otherwise it is
   * computed again, as a cold run would. Every answer is then a function of
   * the snapshot, the query and its depth alone.
   */
  cutoffs = 0;
  cut<T>(value: T): T {
    this.cutoffs++;
    return value;
  }
  /** C-67: the deepest hop reached while computing the current answer. */
  private peak = 0;
  /** C-67: whether a hop at this depth is over the budget; records the hop. */
  over(depth: number): boolean {
    if (depth > this.peak) this.peak = depth;
    if (depth <= MAX_HOPS) return false;
    count("go.hopLimit");
    return true;
  }
  /**
   * C-67: a cached lookup. A kept answer is reused only when its hops fit
   * what is left of the budget at this depth. A lookup met again while it is
   * being answered is a cycle: it ends at once with `cycle` (no hop is
   * spent), and, like a cut, nothing on that route is kept, so which member
   * of a cycle is asked first cannot change any answer.
   */
  kept<T>(
    memo: FileMemo<Kept<T>>,
    key: string,
    depth: number,
    cycle: T,
    compute: () => T,
  ): T {
    const hit = memo.get(key);
    if (hit && depth + hit.height <= MAX_HOPS) {
      this.over(depth + hit.height);
      return hit.value;
    }
    if (this.inProgress.has(key)) {
      count("go.lookupCycles");
      return this.cut(cycle);
    }
    const cutoffs = this.cutoffs;
    const peak = this.peak;
    this.peak = depth;
    this.inProgress.add(key);
    let value: T;
    try {
      value = compute();
    } finally {
      this.inProgress.delete(key);
    }
    const height = this.peak - depth;
    this.peak = Math.max(peak, this.peak);
    if (this.cutoffs === cutoffs) memo.set(key, { value, height });
    return value;
  }
  selections = new FileMemo<Selection>(
    lookupProbe.selectionCapacity ?? SELECTION_CACHE_CAPACITY,
  );
  private decisionFile?: string;

  private beginDecisionFile(path: string): void {
    if (path === this.decisionFile) return;
    this.decisionFile = path;
    for (const memo of [
      this.memo,
      this.values,
      this.views,
      this.selections,
      this.hiddenMemo,
      this.externalMemo,
    ])
      memo.nextFile();
  }

  readonly context: ResolutionContext;
  /** The opt-in toolchain route's decisions over this build's symbols (W3-L). */
  private readonly toolchainRoute: ToolchainRoute;
  constructor(
    readonly moduleId: string,
    context: ResolutionContext,
    /**
     * Only to name an open set's reasons: resolve as if no file were lossy
     * (failed files' directories are not treated as holding unseen ones).
     */
    readonly ignoreLossy = false,
  ) {
    // One fixed order, whatever order the store supplies. (C-67: lookup
    // answers no longer depend on the order; this keeps the output's.)
    this.context = ordered(context);
    this.layout = readLayout(context.contextFiles);
    this.toolchainRoute = new ToolchainRoute(
      this.symbolsById,
      this.context.files,
      moduleId,
    );
  }

  run(): ResolutionResult {
    const added: AddedLink[] = [];
    this.indexGlobalFacts(added);
    const scope = this.context.resolutionFiles;
    if (!scope) this.toolchainRoute.implementsLinks(added);
    for (const pkg of this.pkgs.values())
      if (pkg.symbol && (!scope || scope.has(pkg.symbol.file)))
        for (const path of pkg.files) {
          const file = this.byFileKey.get(`${path}\u0000file`);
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
      ? [...this.context.links].reverse()
      : this.context.links;
    for (const link of links) {
      this.beginDecisionFile(link.file);
      const name = link.data as { builtinName?: boolean } | undefined;
      let decision: Decision;
      try {
        if (
          name?.builtinName &&
          lookupName(this, link.targetName, link.file).e === "none"
        )
          this.builtins.add(link.id);
        decision = resolveLink(this, link);
      } catch {
        // Never let one link fail the project: an unexpected failure (for
        // example on pathological input) leaves that link unresolved.
        decision = UNRESOLVED;
      }
      const source = decision;
      // The opt-in toolchain route decides where it has a fact (W3-L).
      const decided = this.toolchainRoute.decide(link, decision);
      if (decided) {
        decision = decided;
        this.toolchain.set(link.id, {
          upgrade: decided.toolchain!,
          from: decided.from!,
          ...(decided.sourceOnly ? { sourceOnly: decided.sourceOnly } : {}),
        });
      }
      // A target outside the checkout (C-14), only where there is no
      // checkout target, candidate set or failure: the toolchain's selection
      // when it has one, else what the source proves.
      if (!decision.invalid?.length && !decision.ids.length) {
        let library: LibraryTarget | LibraryTarget[] | undefined;
        let fromToolchain = false;
        try {
          library = toolchainLibrary(this, link);
          fromToolchain = !!library;
          library ??= libraryOf(this, link);
          if (!library && (link.kind === "calls" || link.kind === "references"))
            library = stdMemberTarget(this, link);
        } catch {
          library = undefined;
        }
        if (library) {
          if (fromToolchain)
            this.toolchain.set(
              link.id,
              this.toolchainRoute.libraryNote(source),
            );
          if (Array.isArray(library))
            // Several imports may declare the qualifier: a set of their units.
            resolutions.push({
              linkId: link.id,
              candidateIds: [],
              libraries: library,
            });
          else resolutions.push({ linkId: link.id, library });
          continue;
        }
      }
      const {
        ids,
        definite,
        limit = CANDIDATE_LIMIT,
        open,
        dispatch,
      } = decision;
      const distinct = unique(ids).sort();
      // Backstop: a link about to be emitted as not resolved (anything but a
      // definite target or an interface-dispatch set over known types) fails
      // when any type its source mentions needs a failed file.
      if (
        !decision.toolchain &&
        !decision.invalid?.length &&
        !(decision.dispatch && distinct.length) &&
        !(distinct.length === 1 && definite) &&
        this.failedFiles.size
      ) {
        let cause: string[];
        try {
          cause = this.involvedCause(link);
        } catch {
          cause = [];
        }
        if (cause.length) {
          this.invalid.set(link.id, cause);
          continue;
        }
      }
      if (decision.invalid?.length) {
        this.invalid.set(link.id, decision.invalid);
        continue;
      }
      if (distinct.length === 1 && definite)
        resolutions.push({ linkId: link.id, targetId: distinct[0]! });
      else if (distinct.length > 1 && distinct.length <= limit) {
        resolutions.push({ linkId: link.id, candidateIds: distinct });
        // A verified implementer set (toolchain) carries only its own reasons.
        if (decision.toolchain) {
          if (open?.length) this.open.set(link.id, [...open]);
          continue;
        }
        const reasons = this.reasons(link, distinct, open);
        // Interface dispatch is always open: membership is unverified.
        if (dispatch && !reasons.includes("structural-match-unverified"))
          reasons.push("structural-match-unverified");
        if (decision.unseen && !reasons.includes("declarations-may-be-unseen"))
          reasons.push("declarations-may-be-unseen");
        if (reasons.length) this.open.set(link.id, reasons);
      } else if (distinct.length > limit)
        // Too many to list: unresolved with the name kept; a cut list could omit the target.
        this.overflow.set(link.id, { candidates: distinct.length, cap: limit });
      else if (decision.unseen)
        // A dispatch with no valid member: unresolved, its members may be unseen.
        this.open.set(link.id, ["declarations-may-be-unseen"]);
      else if (decision === AMBIGUOUS_IMPORT)
        // Several modules provide the package: unresolved, with the reason.
        this.open.set(link.id, ["import-destination-uncertain"]);
      else if (!distinct.length && libraryMember(this, link))
        this.libraryMembers.add(link.id);
      else if (
        !distinct.length &&
        (link.data as { localParameter?: unknown } | undefined)?.localParameter
      )
        this.locals.add(link.id);
    }
    return { resolutions, links: added };
  }

  // ---- the standard-library table (C-17) ---------------------------------

  directives = new Map<string, string | undefined>();

  stdPackages = new Map<string, string | null>();

  // ---- library targets (C-14) -------------------------------------------

  originMemo = new Map<string, LibraryOrigin | null>();

  /**
   * Why a set is open, truthfully. `declarations-may-be-unseen` (layer 1) when a
   * member is in a lossy package, or when the set would not be open with no file
   * lossy; `external-implementers-possible` only when
   * it is open even then.
   */
  private reasons(
    link: GraphLink,
    ids: string[],
    open: OpenReason[] | undefined,
  ): OpenReason[] {
    const unseen = "declarations-may-be-unseen" as const;
    const external = "external-implementers-possible" as const;
    const given = open ?? [];
    if (!this.lossyPackages.size) return [...given];
    const lossyMember = ids.some((id) => {
      const symbol = this.symbolsById.get(id);
      return !!symbol && lossy(this, pkgOf(this, symbol));
    });
    // Open for outside implementers only if it still is without the lossy
    // files (the dispatch label "structural only" counts as not).
    if (
      given.includes(external) &&
      !resolveLink(this.shadow(link.file), link).open?.includes(external)
    )
      return unique([unseen, ...given.filter((reason) => reason !== external)]);
    return unique(lossyMember ? [...given, unseen] : given);
  }

  private shadowResolver?: GoResolver;
  /** The project without lossy packages (only to name reasons). */
  private shadow(path: string): GoResolver {
    if (!this.shadowResolver) {
      count("go.shadowResolvers");
      this.shadowResolver = new GoResolver(this.moduleId, this.context, true);
      this.shadowResolver.indexGlobalFacts([]);
    }
    this.shadowResolver.beginDecisionFile(path);
    return this.shadowResolver;
  }

  // ---- indexing ----------------------------------------------------------

  private indexGlobalFacts(added: AddedLink[]): void {
    stageSync("go.globalIndex", () => {
      index(this);
      implementsLinks(this, added);
      if (lookupProbe.forget)
        for (const memo of [
          this.memo,
          this.values,
          this.views,
          this.selections,
          this.hiddenMemo,
          this.externalMemo,
        ])
          memo.clearShared();
    });
  }

  /** Directories with a `vendor/` directory holding captured files (C-14). */
  vendorRoots = new Set<string>();
  /** Directories holding captured files (C-14: test-data package trees). */
  fileDirectories = new Set<string>();

  /**
   * Go import rules over the snapshot, in the importing file's own module
   * context: the packages the path may be, and whether which one Go uses is
   * uncertain (several possible destinations, not all of them captured: one is
   * outside the project, or a directory has no captured package). Counting the
   * captured candidates is never proof.
   */
  importMemo = new Map<string, ImportTargets>();

  buildableMemo = new Map<string, boolean>();

  /** Packages with a method on an alias receiver that could not be followed. */
  uncertainMethodSets = new Set<string>();

  /** Aliases being followed: a cycle (`type A = B; type B = A`) is unknown. */
  aliasesFollowed = new Set<string>();
  variantMemo = new Map<string, GraphSymbol[] | undefined>();

  views = new FileMemo<Kept<View>>();

  constraints = new Map<string, Formula | undefined>();
  ownMethodsIndex?: Map<string, GraphSymbol[]>;

  /** The lookups the failed-file backstop (`involvedCause`) asks. */
  private readonly causeLookups: CauseLookups = {
    typeFromRef: (ref, from, depth) => typeFromRef(this, ref, from, depth),
    declaredTypes: (ref, from) => declaredTypes(this, ref, from),
    lookupName: (name, from) => lookupName(this, name, from),
    denote: (desc, from, depth) => denote(this, desc, from, depth),
    select: (desc, from, depth, fields) =>
      select(this, desc, from, depth, fields),
    embedsBySource: this.embedsBySource,
  };
  /** The failed files a link certainly depends on (see `involvedCause`). */
  private involvedCause(link: GraphLink): string[] {
    return involvedCause(this.causeLookups, link);
  }

  reachSets = new Map<string, Set<string>>();

  hiddenMemo = new FileMemo<boolean>();

  externalMemo = new FileMemo<boolean>();
}
/** The context's files, symbols and links in a fixed, source-based order. */
function ordered(context: ResolutionContext): ResolutionContext {
  const place = (item: {
    file: string;
    range: { start: number; end: number };
    kind: string;
  }) => [item.file, item.range.start, item.range.end, item.kind] as const;
  const byPlace = (a: ReturnType<typeof place>, b: ReturnType<typeof place>) =>
    compareText(a[0], b[0]) ||
    a[1] - b[1] ||
    a[2] - b[2] ||
    compareText(a[3], b[3]);
  return {
    ...context,
    files: [...context.files].sort((a, b) => compareText(a.path, b.path)),
    symbols: [...context.symbols].sort(
      (a, b) =>
        byPlace(place(a), place(b)) ||
        compareText(a.identity, b.identity) ||
        compareText(a.id, b.id),
    ),
    links: [...context.links].sort(
      (a, b) =>
        byPlace(place(a), place(b)) ||
        compareText(a.targetName, b.targetName) ||
        compareText(a.id, b.id),
    ),
  };
}
