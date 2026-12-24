// SPDX-License-Identifier: MIT
import type { DependencyReader } from "./dependency-source.js";
import type {
  AddedLink,
  GraphLink,
  GraphSymbol,
  Json,
  LinkResolution,
  ParseResult,
  ProjectAnalysisContext,
  ResolutionContext,
} from "../../types.js";
import type { Crate, crates } from "./cargo.js";
import type { LibraryAudit } from "./library-audit.js";
import type { MacroScopeAudit } from "./macro-scope.js";
import { readAttributeContexts } from "./resolve-attributes.js";
import { decideLinks } from "./resolve-decide.js";
import { layoutCrates } from "./resolve-layout.js";
import { collectOpaqueCrateAliases } from "./resolve-lookup-path.js";
import { indexAttributeSites } from "./resolve-macro-identity.js";
import { collectStandardImportProviders } from "./resolve-macro-safety.js";
import { indexMembers } from "./resolve-members.js";
import { indexDerefImpls, indexNames } from "./resolve-name-tables.js";
import { indexImportsInScope } from "./resolve-methods.js";
import { indexSymbols } from "./resolve-places.js";
import { reportMissing, retryLibrarySites } from "./resolve-retry.js";
import { finishSetup, prepareScopeEffects } from "./resolve-scope-effects.js";
import { indexStandardMacroUses } from "./resolve-standard-macros.js";
import { RustResolver } from "./resolve-state.js";
import { indexMacrosAndImports } from "./resolve-text-macros.js";
import { libraryTraitImplMethods } from "./resolve-trait-objects.js";

/**
 * C-36: the files whose links a pass decides (all when `files` is absent).
 * The resolver reports the lookup cycle and depth cuts it met: `decisionCuts`
 * while deciding those links, `runCuts` in the whole run. Only a cut answer
 * can depend on which lookups ran first.
 */
export interface RustDecisionScope {
  files?: ReadonlySet<string>;
  decisionCuts?: number;
  runCuts?: number;
}

/**
 * C-36, for the differential fuzzer only (scripts/reindex/fuzz-order.ts):
 * the order in which the first decision loop visits the links, as a
 * permutation of their indexes. The loop's outputs are put back in link
 * order afterwards, so only the order in which the caches fill changes.
 * Unset in production.
 */
export const rustDecisionOrder: {
  permute?: ((count: number) => readonly number[]) | undefined;
} = {};

export function resolveRust(
  ctx: Pick<ResolutionContext, "projectId" | "symbols" | "links"> & {
    linkProgress?: ProjectAnalysisContext["linkProgress"];
    contextFiles: Parameters<typeof crates>[0];
    /** Its crates, when the caller has worked them out (index-input.ts). */
    crates?: readonly Crate[];
    /** Locked dependency source of this index (dependency-source.ts). */
    dependencyReader?: DependencyReader;
    files: readonly {
      path: string;
      module: string;
      result: Pick<ParseResult, "status" | "diagnostics" | "data">;
    }[];
  },
  uncertain?: (
    link: GraphLink,
    targets: GraphSymbol[],
    reason: string,
    files?: string[],
    attributes?: readonly string[],
  ) => void,
  markPresence?: (
    symbol: GraphSymbol,
    attributes: string[],
    conditions: string[],
    /**
     * C-43 review: the conditions of the modules the symbol is declared in
     * (`#[cfg(..)] mod x;`, through every enclosing declaration). Not stored
     * on the symbol: only the toolchain route reads them.
     */
    moduleConditions: string[],
  ) => void,
  markConditions?: (link: GraphLink, conditions: string[]) => void,
  /** Derived links (R1-K: calls written in macro bodies, at each invocation). */
  derived?: (link: AddedLink) => void,
  libraryAudit?: LibraryAudit,
  /** C-10: analysis notes merged into a link's data (receiver typing). */
  annotate?: (link: GraphLink, extra: Record<string, Json>) => void,
  markScopeResult?: (link: GraphLink, assumed: boolean) => void,
  scopeAudit?: MacroScopeAudit,
  /** C-36: decide only these files' links; every fact still comes from all files. */
  decide?: RustDecisionScope,
): LinkResolution[] {
  const st = new RustResolver(
    ctx,
    uncertain,
    markPresence,
    markConditions,
    derived,
    libraryAudit,
    annotate,
    markScopeResult,
    scopeAudit,
    decide,
  );
  setUpResolver(st);
  decideLinks(st);
  return finishResolutions(st);
}

/**
 * What follows the decision loop: the library lookups and retries, the links
 * derived from them and, last, why links stay open: those lookups fill the
 * caches too, so no target depends on whether a run reports reasons.
 */
export function finishResolutions(st: RustResolver): LinkResolution[] {
  retryLibrarySites(st);
  if (st.derived) libraryTraitImplMethods(st, st.resolutions, st.derived);
  reportMissing(st);
  if (st.decide) {
    st.decide.decisionCuts = st.cycleCuts - st.decisionCuts;
    st.decide.runCuts = st.cycleCuts + st.isolatedCuts;
  }
  return st.resolutions;
}

/** The project-wide facts every decision reads. */
export function setUpResolver(st: RustResolver) {
  readAttributeContexts(st);
  indexSymbols(st);
  indexNames(st);
  layoutCrates(st);
  indexMacrosAndImports(st);
  collectOpaqueCrateAliases(st);
  indexStandardMacroUses(st);
  collectStandardImportProviders(st);
  prepareScopeEffects(st);
  finishSetup(st);
  indexMembers(st);
  indexDerefImpls(st);
  indexImportsInScope(st);
  indexAttributeSites(st);
  st.libraryRefusals = [];
}
