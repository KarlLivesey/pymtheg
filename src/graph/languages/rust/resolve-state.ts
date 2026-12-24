// SPDX-License-Identifier: MIT
import type { GraphLink, GraphSymbol, LinkResolution } from "../../types.js";
import type { Crate } from "./cargo.js";
import type { BlockingMacro } from "./library-audit.js";
import { preludeDerives } from "./library-std.js";
import {
  type ImportExpansion,
  createLookupMemo,
  type LookupMemo,
  type LookupTrace,
} from "./lookup-memo.js";
import type {
  MacroScopeBlocker,
  MacroScopeEffect,
  MacroScopeMode,
} from "./macro-scope.js";
import type { MacroUseImport } from "./parse.js";
import type {
  AttributeContext,
  AttributeOrigin,
  Data,
  Found,
  Method,
  OpaqueOrigin,
  Place,
  Refusal,
  ScopeRead,
  ScopeRetry,
  ScopeTrace,
  TextMacro,
  TraitRisk,
  Typing,
} from "./resolve-types.js";
import type { resolveRust } from "./resolve.js";

type Args = Parameters<typeof resolveRust>;
/**
 * The state of one `resolveRust` run: its inputs, the facts it indexes during
 * setup, the lookup caches and the modes the lookups run under. The
 * resolver's functions in the `resolve-*.ts` files beside this one take it
 * as their first parameter.
 */
export class RustResolver {
  // Library proofs use the ordinary scoped lookup with a separate cache key.
  // The analysis pass and existing checkout decisions use the original route.
  libraryLookup = false;

  libraryAttributeStart: number | undefined;

  libraryImportScope: string | undefined;

  libraryProbe = false;

  protectModuleImports = true;

  scopeMode: MacroScopeMode = "baseline";

  macroIdentityProbe = false;

  macroIdentityFlavor: "attribute" | "bang" | undefined;

  macroIdentityPrelude: string | undefined;

  /** A library lookup of a macro path, which rustc resolves at expansion. */
  expansionLookup = false;

  /** That macro path's bare name, when the standard prelude binds it. */
  expansionPrelude: string | undefined;

  auditingMacroIdentity = false;

  auditedMacroRefusal: string | undefined;

  // Cache only unproved import namespaces, never targets or positive proofs.
  // Facts are immutable for this run; caller conditions and placement are in
  // the key. A failed proof keeps alternatives, it never asserts a binding.
  unprovedImports = new Map<string, ScopeTrace | null>();

  cycleCuts = 0;

  // Cuts met by isolated scope probes, whose counter is restored afterwards.
  isolatedCuts = 0;

  // C-36: helper re-entries met so far. A re-entry answers for the caller's
  // stack, so an answer computed under one is never cached. Other cuts met
  // inside a lazily cached computation are its own: it starts its lookups
  // with an empty stack, so they do not depend on who asked.
  reentries = 0;

  readonly namespaceParents = new WeakMap<Place, number>();

  nextNamespaceParent = 0;

  readonly implicationCache = new Map<string, boolean>();

  readonly possibilityCache = new Map<string, boolean>();

  readonly attributeBindings = new Map<
    string,
    {
      names: string[];
      unknown: boolean;
      helperUnknown?: boolean;
      macroUse?: boolean;
      macroUseImports?: MacroUseImport[];
    }
  >();

  contextsByFile!: Map<string, AttributeContext[]>;

  inferredHelperNames!: Set<string>;

  // A finite graph of captured module exports. A glob transfers only names
  // visible in its source module; opaque/unreadable output contributes none
  // under E4. This is positive binding evidence, never an export-completeness
  // claim or a semantic target resolution.
  capturedMacroExports: Map<string, Set<string>> | undefined;

  capturedHelperExports: Map<string, Set<string>> | undefined;

  buildingHelperExports = false;

  // E5 (owner): unseen output/exports do not bind inferred derive-helper names.
  // Captured symbols and named imports still defeat the item-level inference.
  readonly assumeUnseenHelperBindings = true;

  helperImportProviders: ReadonlySet<string> | undefined;

  /**
   * C-36: the rule every lazily filled cache follows. An answer is stored
   * only if it does not depend on the caller: no helper re-entry occurred
   * while computing it, and it was not computed inside an import expansion
   * or a macro import of the caller (`importExpansions`,
   * `activeMacroImports`), whose cuts and textual-macro answers belong to
   * the caller's stack. The scope-read trace of the computation is stored
   * with it and replayed on a hit, as a lookup memo hit replays its own, so
   * the retry decision is the same for a hit and a fresh computation.
   */
  // Lookup state the lazy caches read, declared before setup uses them.
  /** The deepest lookup stack reached so far (see `lookupHeights`). */
  deepestLookup = 0;

  activeLookup:
    | {
        trace: LookupTrace;
        seen: Set<string>;
        expansion: ImportExpansion | undefined;
      }
    | undefined;

  readonly auditedLookupReads = new WeakMap<Found, ScopeRead[]>();

  readonly modeBit = { proven: 1, assumed: 2 } as const;

  scopeChanges = 0;

  readonly rootScopeReads: ScopeRead[] = [];

  readonly internedScopeReads = new Map<string, Map<string, ScopeRead>>();

  scopeReads: ScopeRead[] | undefined;

  readonly activeMacroImports: GraphLink[] = [];

  /**
   * The imports being expanded by their own path (resolveUse), innermost
   * last, each with the length of the caller's path appended to its written
   * one. A written segment of an import's path is never resolved through
   * the import itself (resolve-in-scope.ts).
   */
  readonly ownPaths: { link: GraphLink; suffix: number }[] = [];

  /** The lowest `ownPaths` index whose import was left out of a lookup's
   * candidates since the current find began (Infinity for none): an answer
   * that depends on an import its lookup did not start is not kept. */
  exclusionFloor = Infinity;

  importExpansions = new Map<string, number[]>();

  /** Scope-read traces of stored lazy answers, per cache, by the same key. */
  readonly lazyTraces = new WeakMap<object, Map<string, ScopeTrace>>();

  /**
   * Heights of stored lazy answers, per cache, by the same key: how deep the
   * lookups of the computation went. Each of its lookups starts with an empty
   * stack, so this is the depth a fresh computation reaches whatever the
   * caller.
   */
  readonly lazyHeights = new WeakMap<object, Map<string, number>>();

  /** Lazy computations under way, by cache and key. */
  lazyBusy = new Set<string>();

  readonly attributeShadowCache = new Map<string, boolean>();

  attributeContextReady = false;

  anyUnverifiedDirectory = false;

  helperReady = false;

  helperBusy = new Set<string>();

  readonly helperCache = new Map<string, boolean>();

  readonly deferredHelpers: AttributeOrigin[] = [];

  readonly toolRegistrations = new Map<string, number>();

  readonly itemPresenceCache = new Map<string, string[]>();

  failedFiles!: Set<string>;

  symbols!: GraphSymbol[];

  files!: Set<string>;

  packages!: Crate[];

  byLocalKey!: Map<string, GraphSymbol>;

  /** File then full variant identity. A duplicate has no unique declaration. */
  readonly variantsByFile = new Map<string, Map<string, GraphSymbol | null>>();

  readonly moduleDeclarations = new Map<string, GraphSymbol[]>();

  units!: Map<string, GraphSymbol>;

  readonly places: Place[] = [];

  readonly recursivePlaces: Place[] = [];

  readonly moduleTargets = new Map<string, GraphSymbol[]>();

  readonly modulePlaces = new Map<string, Place[]>();

  /** The same places by module and crate root (`modulePlacesIn`). */
  readonly crateModulePlaces = new Map<string, Map<string, Place[]>>();

  readonly moduleIncomplete = new Set<string>();

  readonly moduleConditions = new Map<string, string[]>();

  readonly roots = new Map<string, Place>();

  readonly placesByScope = new Map<string, Place[]>();

  readonly ownerCache = new Map<string, Place[]>();

  // C-57 (Sol review of eb77db7b, item 4): each file's placement guard, from
  // its places: a file a `cfg_attr(path)` route makes the module, or a file
  // under one, is that module only under its routes' predicates. Items are found by module path,
  // so a lookup in one alternative also sees the other alternative's items:
  // their file's guard must hold with the lookup's conditions.
  readonly placementGuards = new Map<string, string[][] | null>();

  // C-57: the crates where a module lookup depends on the access's own
  // conditions: a module file there has a placement guard or failed. The
  // module filter below reads the access's conditions only for such files
  // in the access's own crate, so only there are they part of the lookup
  // key (elsewhere they split the memo for nothing: dioxus indexed twice as
  // slowly).
  readonly accessSensitiveCrates = new Set<string>();

  readonly failedByScope = new Map<string, string[]>();
  readonly failedByCrate = new Map<string, string[]>();

  // Memo for globsMayReachFailedFile: crate root -> a failed file is reachable.
  readonly failedReach = new Map<string, boolean>();

  failedRoots: Set<string> | undefined;

  readonly opaqueScopes = new Set<string>();

  readonly libraryOpaqueScopes = new Set<string>();

  readonly hardOpaqueScopes = new Set<string>();

  readonly opaqueAttributeStarts = new Map<string, Set<number>>();

  internalFailures!: Set<string>;

  readonly table = new Map<string, GraphSymbol[]>();

  readonly associatedNames = new Map<string, GraphSymbol[]>();

  directText!: TextMacro[];

  // macro_use transfers a module's ending textual scope, recursively across
  // captured module files. Source order within that ending scope is retained.
  modules!: GraphSymbol[];

  readonly textMacrosByFile = new Map<
    string,
    { named: Map<string, TextMacro[]>; unseen: TextMacro[] }
  >();

  readonly externCratesByFile = new Map<string, GraphLink[]>();

  readonly importsByScope = new Map<
    string,
    { explicit: Map<string, GraphLink[]>; globs: GraphLink[] }
  >();

  readonly packagesByManifest = new Map<string, Crate[]>();

  readonly membersByOwner = new Map<string, GraphSymbol[]>();

  memo = new Map<string, Found>();

  retryMemo = new Map<string, Found>();

  // Lookup keys repeat paths and names across memo entries and cycle traces.
  // Keep IDs stable for this resolution. After the table fills, new strings
  // stay strings, which JSON distinguishes from assigned numeric IDs.
  readonly lookupTexts = new Map<string, number>();

  // C-36: how much deeper than its entry each memoised lookup went. A hit
  // that a fresh lookup could not have finished within the depth limit is not
  // used, so whether a lookup reaches the limit never depends on what other
  // lookups happened to memoise first.
  readonly lookupHeights = new WeakMap<Found, number>();

  // Incomplete results are reusable only with the same active guards and
  // expansion limits. A cycle cut here can be a real route in another search.
  incompleteLookups: LookupMemo<Found> = createLookupMemo();

  observedIncompleteGuards = new Set<string>();

  observedImportProofs = new Set<string>();

  lookupRevision = 0;

  lookupFactsFinal = false;

  earlyLookupEpoch = false;

  readonly opaqueStandardRoots = new Map<string, Set<string>>();

  readonly methodIndex = new Map<string, Method[]>();

  /** Each impl's self-type targets, and whether that set is not certain in
   * some place the impl is compiled (an `impl` → type ownership link is
   * stored only when certain). */
  readonly implSelfTypes = new Map<
    string,
    { ids: Set<string>; uncertain: boolean }
  >();

  readonly reachableCache = new Map<string, Set<string>>();

  /** Derive macros the standard prelude brings, from the std table. */
  readonly standardDerives = preludeDerives;

  // On stable Rust a derive name resolves among derive macros only, which
  // come from proc-macro crates (use, path, `#[macro_use] extern crate`) or
  // the standard prelude. `macro_rules!` macros are function-like on stable
  // (`macro_rules!` derives are unstable, E0658), and a bang `macro_rules!
  // Debug` coexists with `#[derive(Debug)]` (R1-K controls2/d1, d2), so
  // `#[macro_use] mod m;` cannot change a derive. A named extern-crate import
  // list risks only the names it lists; a bare one risks every name (strict).
  readonly macroUseCrates = new Map<string, Set<string> | null>();
  // The derive and attribute macros among them: only proc macros, which come
  // from proc-macro crates in the imported crate's dependency closure.
  readonly macroUseProcNames = new Map<string, Set<string> | null>();

  readonly sysrootNames = new Set(["std", "core", "alloc"]);

  macroSites!: Map<string, GraphLink>;

  /** File-level invocations whose input can supply an item name. */
  readonly macroItemNameSites = new Set<string>();

  // A captured `macro_rules!` definition binds a bare name only where it is
  // in textual scope, or through a path or import (checked by
  // importedStandardName). Other macro bindings stay project-wide (R1-K).
  textualMacroNames!: Set<string>;

  visibleMacroNames!: Set<string>;

  visiblePrefixes!: Set<string>;

  standardImportProviders: ReadonlySet<string> | undefined;

  readonly unsafeStandardScopes = new Set<string>();

  readonly opaqueOrigins = new Map<string, OpaqueOrigin[]>();

  readonly scopeEffects = new Map<OpaqueOrigin, MacroScopeEffect>();

  readonly scopeBounds = new Map<string, MacroScopeEffect>();

  scopeEffectsReady = false;

  /** The modes decisions began with; set when bounds become lazy. */
  decisionModes: Record<string, unknown> | undefined;

  /** Opaque scopes whose bound has been computed (ensureScopeBound). */
  readonly boundScopes = new Set<string>();

  preparingScopes = false;

  readonly foldedMacroNames = new Map<string, string>();

  capturedImportProviders: ReadonlySet<string> | undefined;

  // Only captured dependency edges prove reach. Unknown edges never accuse a
  // failed file in an unrelated crate; they cannot justify invalid-code.
  dependencyGraphKnown!: boolean;

  readonly failureCache = new Map<string, string[]>();

  // C-36: setup computes every symbol's presence and conditions, as a cold
  // pass does, so the caches it fills are the same whatever the decision
  // scope; only the callbacks are limited to the decided files.
  /**
   * C-43 review: the conditions of every module declaration the symbol's
   * file is reached through (a place's conditions include its parents').
   * A file no module declaration reaches (`mod x;` written only inside a
   * macro invocation such as `cfg_if!`) may be conditional in ways the
   * source cannot see: it is marked `?module-not-declared`. A module path
   * reached through more than one file at some level of the chain
   * (`#[cfg(unix)] #[path = ..] mod imp;` beside a `cfg(windows)` twin, or
   * `#[cfg_attr(unix, path = ..)]` alternatives) is marked `?module-twin`:
   * the same path names another item in another configuration.
   */
  modulePathFiles: Map<string, Set<string>> | undefined;

  readonly unknownImpls = new Map<string, GraphSymbol[]>();
  readonly unknownInherent = new Map<string, Set<string>>();

  readonly memberOwners = new Map<string, GraphSymbol>();

  readonly extensionNames = new Set<string>();

  /** Checkout traits declaring each method, including methods without bodies. */
  readonly traitsByMethod = new Map<string, GraphSymbol[]>();

  readonly allMembers = new Map<string, GraphSymbol[]>();

  readonly defaultMembers = new Map<string, GraphSymbol[]>();

  readonly unknownTraitRoots = new Set<string>();

  readonly foreignTraits = new Map<string, Set<string>>();

  readonly unknownForeignTraits = new Set<string>();

  readonly unknownCache = new Map<string, Map<string, GraphSymbol[]>>();

  // C-10: imports that could bring a trait into scope at a call site.
  readonly importsInScope = new Map<string, GraphLink[]>();

  readonly riskCache = new Map<string, TraitRisk>();

  /** Checkout traits by `file|scope` of their declaration. */
  readonly traitsByScope = new Map<string, GraphSymbol[]>();

  /** Impls of `Deref` by the id of the checkout type they are for. */
  readonly derefImpls = new Map<string, GraphSymbol[]>();

  /** Associated types and aliases named `Target`, by file. */
  readonly targetTypes = new Map<string, GraphSymbol[]>();

  /** Names that can mean a type other than by its own name: import aliases
   * and type aliases anywhere in the checkout. */
  readonly aliasNames = new Set<string>();

  /** An impl's one checkout trait, "std", or null (trait-risk). */
  readonly implTraits = new Map<string, GraphSymbol | "std" | null>();
  /** Whether an impl is written for a checkout nominal type (trait-risk). */
  readonly implOwnSelf = new Map<string, boolean>();

  /**
   * The traits a type implements outside the checkout's own traits: written
   * impls, derives, and (for an attribute that can generate code) unknown.
   */
  readonly outsideCache = new Map<
    string,
    { names: Set<string>; unknown: boolean }
  >();

  typingCache = new Map<string, Typing>();

  /** Shapes the method lookup can name; others report their gap. */
  /**
   * C-15: receiver gaps fixed by the written shape of a declaration that
   * was found (or of the expression). Unread files cannot change them.
   */
  readonly shapeGaps = new Set([
    "unit-return",
    "impl-trait",
    "trait-object",
    "aggregate",
    "generic-return",
    "generic-field",
    "associated-type",
    "trait-self",
    "reference-to-reference",
    "deref-owned",
    "future-receiver",
    "await-non-async",
    "field-unknown",
    "field-private",
    "callee-kind",
  ]);

  /** C-15: parser receiver gaps that depend on a macro or a named value. */
  readonly namedReceiverGaps = new Set([
    "macro",
    "binding-unproved",
    "uninitialized",
    "non-local-value",
    "path-value",
  ]);

  pathCallCache = new Map<string, Found>();

  /** C-36: the height of each stored path-call answer, as for lazy answers. */
  pathCallHeights = new Map<string, number>();

  libraryRefusals: Refusal[] = [];

  diagnosingLibrary = false;
  /** The last library lookup named a crate whose source is not downloaded. */
  libraryUndownloaded = false;

  libraryDiagnostic: string | undefined;

  readonly attributesByStart = new Map<string, GraphLink[]>();

  readonly noMacroNames = new Set<string>();

  readonly auditedOrigins = new Map<OpaqueOrigin, MacroScopeBlocker[]>();

  readonly resolutions: LinkResolution[] = [];

  readonly librarySites: ScopeRetry[] = [];

  /**
   * `implements` links whose trait only a macro-scope retry found: no method
   * links are derived from them (`traitImplMethods`).
   */
  readonly retriedImpls = new Set<string>();

  missing:
    | Map<
        string,
        { link: GraphLink; facts: Data; eligible: boolean; reason?: string }
      >
    | undefined;

  decisionCuts!: number;

  readonly macroAssessments = new Map<OpaqueOrigin, BlockingMacro[]>();
  constructor(
    readonly ctx: Args[0],
    readonly uncertain: Args[1],
    readonly markPresence: Args[2],
    readonly markConditions: Args[3],
    readonly derived: Args[4],
    readonly libraryAudit: Args[5],
    readonly annotate: Args[6],
    readonly markScopeResult: Args[7],
    readonly scopeAudit: Args[8],
    readonly decide: Args[9],
  ) {}
}
