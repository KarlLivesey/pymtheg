// SPDX-License-Identifier: MIT
// The Rust analysis and resolve phases, run in a worker or inline.
import type {
  AddedLink,
  AnalyzedFile,
  GraphFile,
  Json,
  LibraryTarget,
  LinkResolution,
} from "../../types.js";
import { fileFacts } from "../../identity.js";
import { resolveRust, type RustDecisionScope } from "./resolve.js";
import { macroScopeAssumption } from "./macro-scope.js";
import { rustFingerprint } from "./incremental.js";
import { nameDeltaScope, surfaceNameDelta } from "./name-delta.js";
import { linkOrder, pathOrder, symbolOrder } from "./order.js";
import {
  analysisInput,
  beyondTest,
  crateRoots,
  decodedInput,
  OPEN_DATA,
  resolutionInput,
  type RustAnalysisInput,
  type ScopedRequest,
  type ToolchainDecisions,
} from "./index-input.js";
import { decideToolchain } from "./index-toolchain.js";
import {
  openDependencySources,
  type DependencyReader,
  type DependencySources,
} from "./dependency-source.js";

const TARGET_HINT_LIMIT = 16;

/**
 * C-36: why the edited files' links cannot be re-decided alone, or undefined
 * with their analyzed results when they can. Every other file keeps its
 * stored annotations and decisions only when (1) each edited file is clean
 * before and after, (2) its surface is unchanged, before and after analysis,
 * except for by-name items (name-delta.ts), whose names put every file that
 * spells one in the scope, and (3) no lookup cut was met while deciding the
 * scope's links, with its new facts
 * and with its old ones, in the analysis and the resolution pass. Answers
 * met without a cut do not depend on which lookups ran before them, so the
 * edited file's decisions equal a cold index's, and adding or removing its
 * lookups cannot change another file's. When all of an edited file's facts,
 * before and after analysis, are the same up to offset ranks, its old lookups
 * are its new ones, and the new check stands for both.
 */
function scopedAnalysis(request: ScopedRequest):
  | { reason: string }
  | {
      files: Pick<GraphFile, "path" | "result">[];
      scope: readonly string[];
      /** The resolution of the scope over the analyzed records. */
      resolution: ReturnType<typeof rustPhases.resolve>["result"];
      cuts: number;
      isomorphic: boolean;
    } {
  const {
    projectId,
    files,
    contextFiles,
    dependencySources,
    scope: edited,
    previous,
  } = request;
  const dependencyReader = request.dependencyReader;
  const sources = dependencySources
    ? { dependencySources, ...(dependencyReader ? { dependencyReader } : {}) }
    : {};
  const before = new Map(previous.map((file) => [file.path, file]));
  const current = new Map(files.map((file) => [file.path, file]));
  const roots = crateRoots(contextFiles, files);
  // Isomorphic: every fact of the file is the same up to offset ranks, so
  // its old and new lookups are the same and one check covers both.
  let isomorphic = true;
  // Names of by-name items the edits added, removed or changed: the files
  // that spell one are decided again with the edited ones.
  const names = new Set<string>();
  for (const path of edited) {
    const old = before.get(path),
      now = current.get(path);
    if (!old || !now) return { reason: "previous-record" };
    if (old.result.status !== "clean" || now.result.status !== "clean")
      return { reason: "status" };
    const oldInput = analysisInput(old, roots).result,
      newInput = analysisInput(now, roots).result;
    if (
      rustFingerprint(oldInput, "surface") !==
      rustFingerprint(newInput, "surface")
    ) {
      const delta = surfaceNameDelta(oldInput, newInput);
      if (!delta) return { reason: "surface" };
      for (const name of delta) names.add(name);
    }
    isomorphic &&=
      rustFingerprint(oldInput, "all") === rustFingerprint(newInput, "all");
  }
  let scope = edited;
  if (names.size) {
    const widened = nameDeltaScope(files, edited, names);
    if (!widened) return { reason: "name-delta" };
    scope = widened;
  }
  const restored = files.map((file) => before.get(file.path) ?? file);
  const analysis = rustPhases.analyze({
    projectId,
    files,
    contextFiles,
    ...sources,
    scope,
  });
  if (analysis.decisionCuts) return { reason: "lookup-cut" };
  if (
    !isomorphic &&
    rustPhases.analyze({
      projectId,
      files: restored,
      contextFiles,
      ...sources,
      scope,
    }).decisionCuts
  )
    return { reason: "lookup-cut" };
  const analyzed = new Map(analysis.files.map((file) => [file.path, file]));
  for (const path of edited) {
    const now = analyzed.get(path)!.result,
      old = before.get(path)!.result;
    if (rustFingerprint(now, "surface") !== rustFingerprint(old, "surface")) {
      const delta = surfaceNameDelta(old, now);
      if (!delta || [...delta].some((name) => !names.has(name)))
        return { reason: "analyzed-surface" };
    }
    isomorphic &&= rustFingerprint(now, "all") === rustFingerprint(old, "all");
  }
  const after = files.map((file) => {
    const result = analyzed.get(file.path)?.result;
    return result ? { ...file, result } : file;
  });
  // The check over the analyzed records is the scope's resolution: the
  // resolution phase would read the same records back from the store.
  const resolved = rustPhases.resolve({
    ...resolutionInput(projectId, after, contextFiles, dependencySources),
    ...(dependencyReader ? { dependencyReader } : {}),
    scope,
  });
  if (resolved.decisionCuts) return { reason: "lookup-cut" };
  if (
    !isomorphic &&
    rustPhases.resolve({
      ...resolutionInput(projectId, restored, contextFiles, dependencySources),
      ...(dependencyReader ? { dependencyReader } : {}),
      scope,
    }).decisionCuts
  )
    return { reason: "lookup-cut" };
  return {
    files: analysis.files,
    scope,
    resolution: resolved.result,
    cuts: analysis.cuts,
    isomorphic,
  };
}

export const rustPhases = {
  analyzeScoped(encoded: ScopedRequest) {
    const request = decodedInput(encoded);
    const { projectId, files, contextFiles, dependencySources, toolchain } =
      request;
    // Every pass below reads the same dependency files: one reader for all.
    const dependency = dependencySources
      ? {
          dependencySources,
          dependencyReader: openDependencySources(dependencySources),
        }
      : {};
    const scoped = scopedAnalysis({ ...request, ...dependency });
    if ("files" in scoped) return { scoped: true as const, ...scoped };
    return {
      scoped: false as const,
      reason: scoped.reason,
      ...rustPhases.analyze({
        projectId,
        files,
        contextFiles,
        ...dependency,
        ...(toolchain ? { toolchain } : {}),
      }),
    };
  },
  analyze(encoded: RustAnalysisInput): {
    files: AnalyzedFile[];
    toolchain?: ToolchainDecisions;
    cuts: number;
    decisionCuts: number;
  } {
    const {
      projectId,
      files: listed,
      contextFiles: contexts,
      dependencySources,
      dependencyReader,
      toolchain,
      scope,
    } = decodedInput(encoded);
    const files = pathOrder(listed),
      contextFiles = pathOrder(contexts);
    const inScope = scope ? new Set(scope) : undefined;
    const roots = crateRoots(contextFiles, files);
    const analyzed = files
      .filter((f) => f.result.status !== "failed")
      .map((f) => analysisInput(f, roots));
    const byPath = new Map(analyzed.map((a) => [a.path, a]));
    const updated = files.map((f) => ({
      ...f,
      result: byPath.get(f.path)?.result ?? f.result,
    }));
    const facts = updated.map((f) => fileFacts(projectId, f));
    const unknown = new Map<
      string,
      {
        targets?: string[];
        targetCount?: number;
        reason: string;
        files?: string[] | undefined;
        attributes?: string[] | undefined;
      }
    >();
    const presence = new Map<string, string[]>();
    const conditions = new Map<string, string[]>();
    const assumedScope = new Set<string>();
    const notes = new Map<string, Record<string, Json>>();
    // C-43 review: symbols declared in a cfg-gated module (or a module no
    // declaration reaches), for the toolchain's cfg-variant guard only.
    const moduleGated = new Set<string>();
    // Of those, the ones whose module path has a twin at some level of the
    // chain, or whose module conditions cannot be seen.
    const moduleTwin = new Set<string>();
    // Design B: every symbol's module-chain conditions (`test` included).
    const moduleChain = new Map<string, string[]>();
    const decide: RustDecisionScope = inScope ? { files: inScope } : {};
    const resolutions = resolveRust(
      {
        projectId,
        files: updated,
        contextFiles,
        ...(dependencyReader
          ? { dependencyReader }
          : dependencySources
            ? { dependencyReader: openDependencySources(dependencySources) }
            : {}),
        symbols: symbolOrder(facts.flatMap((f) => f.symbols)),
        links: linkOrder(facts.flatMap((f) => f.links)),
      },
      (l, targets, reason, files, attributes) =>
        unknown.set(l.id, {
          ...(reason === "invalid-code"
            ? {}
            : targets.length > TARGET_HINT_LIMIT
              ? { targetCount: targets.length }
              : { targets: targets.map((t) => t.id).sort() }),
          reason:
            reason !== "invalid-code" && targets.length > TARGET_HINT_LIMIT
              ? reason + "; too-many-targets"
              : reason,
          files: files ? [...new Set(files)].sort() : undefined,
          attributes: attributes?.length
            ? [...new Set(attributes)].sort()
            : undefined,
        }),
      (symbol, attributes, gates, modules) => {
        presence.set(symbol.id, attributes);
        conditions.set(symbol.id, gates);
        if (beyondTest(modules)) moduleGated.add(symbol.id);
        if (modules.length) moduleChain.set(symbol.id, modules);
        if (
          modules.includes("?module-twin") ||
          modules.includes("?module-not-declared")
        )
          moduleTwin.add(symbol.id);
      },
      (link, gates) => conditions.set(link.id, gates),
      undefined,
      undefined,
      (link, extra) => notes.set(link.id, extra),
      (link, assumed) => {
        unknown.delete(link.id);
        if (assumed) assumedScope.add(link.id);
      },
      undefined,
      decide,
    );
    for (let i = 0; i < updated.length; i++) {
      const f = updated[i]!,
        a = inScope && !inScope.has(f.path) ? undefined : byPath.get(f.path);
      if (a)
        a.result.symbols = a.result.symbols.map((symbol, j) => {
          const id = facts[i]!.symbols[j]!.id,
            attributes = presence.get(id);
          symbol = {
            ...symbol,
            data: {
              ...(symbol.data as Record<string, Json>),
              conditions:
                conditions.get(id) ??
                (symbol.data as Record<string, Json>).conditions ??
                [],
            },
          };
          return attributes?.length
            ? {
                ...symbol,
                data: {
                  ...(symbol.data as Record<string, Json>),
                  underOpaqueAttribute: true,
                  opaqueAttributes: attributes,
                },
              }
            : symbol;
        });
      if (a)
        a.result.links = a.result.links.map((l, j) => {
          const id = facts[i]!.links[j]!.id,
            u = unknown.get(id),
            gates = conditions.get(id),
            note = notes.get(id);
          if (gates)
            l = {
              ...l,
              data: { ...(l.data as Record<string, Json>), conditions: gates },
            };
          if (note)
            l = {
              ...l,
              data: { ...(l.data as Record<string, Json>), ...note },
            };
          if (assumedScope.has(id))
            l = {
              ...l,
              data: {
                ...(l.data as Record<string, Json>),
                assumes: [macroScopeAssumption],
              },
            };
          return u
            ? {
                ...l,
                data: {
                  ...(l.data as Record<string, Json>),
                  ...(u.reason === "invalid-code"
                    ? { cause: { files: u.files ?? [] } }
                    : u.targetCount !== undefined
                      ? { targetCount: u.targetCount }
                      : { targets: u.targets ?? [] }),
                  uncertainty: u.reason,
                  ...(u.reason !== "invalid-code" && u.attributes?.length
                    ? { opaqueAttributes: u.attributes }
                    : {}),
                },
              }
            : l;
        });
    }
    return {
      files: inScope ? analyzed.filter((a) => inScope.has(a.path)) : analyzed,
      cuts: decide.runCuts ?? 0,
      decisionCuts: decide.decisionCuts ?? 0,
      ...(toolchain
        ? {
            toolchain: decideToolchain(
              updated,
              facts,
              byPath,
              new Map(resolutions.map((r) => [r.linkId, r])),
              toolchain,
              moduleGated,
              moduleTwin,
              moduleChain,
            ),
          }
        : {}),
    };
  },
  resolve(
    input: Parameters<typeof resolveRust>[0] & {
      scope?: readonly string[];
      dependencySources?: DependencySources;
      dependencyReader?: DependencyReader;
    },
  ) {
    const ctx = {
      ...input,
      ...(input.dependencyReader
        ? { dependencyReader: input.dependencyReader }
        : input.dependencySources
          ? { dependencyReader: openDependencySources(input.dependencySources) }
          : {}),
      files: pathOrder(input.files),
      contextFiles: pathOrder(input.contextFiles),
      symbols: symbolOrder(input.symbols),
      // Publication clears open-link facts after an accepted library offer.
      // An unchanged analysis leaves those settled rows in place. Compare
      // the retained offer against its original source facts again, without
      // changing the published row or requiring an unchanged file write.
      links: linkOrder(
        input.links.map((link) => {
          const data = (link.data ?? {}) as Record<string, Json>;
          const offer = data.toolchainLibrary as
            | Record<string, Json>
            | undefined;
          const routeOff = offer?.routeOff;
          if (
            !offer?.library ||
            "clears" in offer ||
            !routeOff ||
            typeof routeOff !== "object" ||
            Array.isArray(routeOff)
          )
            return link;
          const missing = OPEN_DATA.filter(
            (key) => !(key in data) && key in routeOff,
          );
          return missing.length
            ? {
                ...link,
                data: {
                  ...data,
                  ...Object.fromEntries(
                    missing.map((key) => [key, routeOff[key]!]),
                  ),
                },
              }
            : link;
        }),
      ),
    };
    const links: AddedLink[] = [];
    const decide: RustDecisionScope = ctx.scope
      ? { files: new Set(ctx.scope) }
      : {};
    let resolutions = resolveRust(
      ctx,
      undefined,
      undefined,
      undefined,
      (l) => links.push(l),
      undefined,
      undefined,
      undefined,
      undefined,
      decide,
    );
    // C-43: the toolchain's answer, where the source-only one is still open:
    // a checkout target, or (D24) a library target.
    const upgraded = new Map<string, LinkResolution>();
    for (const link of ctx.links) {
      const record = (link.data as { toolchain?: Record<string, Json> })
        ?.toolchain;
      if (record?.origin !== "toolchain" || record.from === "definite")
        continue;
      if (typeof record.target === "string")
        upgraded.set(link.id, { linkId: link.id, targetId: record.target });
    }
    // D24: library answers the analysis offered, applied where the final
    // source-only answer is open: unresolved, or a candidate set that already
    // holds the identical library target. A source-only checkout or library
    // target stays. The stored target's evidence records the decision.
    const offered = new Map<string, LibraryTarget>();
    for (const link of ctx.links) {
      const offer = (
        link.data as {
          toolchainLibrary?: { library?: Omit<LibraryTarget, "evidence"> };
        }
      )?.toolchainLibrary?.library;
      if (offer)
        offered.set(link.id, {
          ...offer,
          evidence: "toolchain-declaring-path",
        });
    }
    if (offered.size) {
      const keyOf = (t: { ecosystem: string; unit: string; symbol?: string }) =>
        `${t.ecosystem}\u0000${t.unit}\u0000${t.symbol ?? ""}`;
      const seen = new Set<string>();
      resolutions = resolutions.map((r) => {
        const library = offered.get(r.linkId);
        if (!library) return r;
        seen.add(r.linkId);
        if (r.targetId || r.library) return r;
        if (r.candidateIds)
          return (r.libraries ?? []).some((t) => keyOf(t) === keyOf(library))
            ? { linkId: r.linkId, library }
            : r;
        return { linkId: r.linkId, library };
      });
      for (const [linkId, library] of offered)
        if (!seen.has(linkId)) resolutions.push({ linkId, library });
    }
    if (upgraded.size) {
      const seen = new Set<string>();
      resolutions = resolutions.map((r) => {
        const answer = upgraded.get(r.linkId);
        if (answer === undefined) return r;
        seen.add(r.linkId);
        return r.candidateIds || (!r.targetId && !r.library) ? answer : r;
      });
      for (const [linkId, answer] of upgraded)
        if (!seen.has(linkId)) resolutions.push(answer);
    }
    return {
      result: {
        resolutions,
        links,
        missingLinkReason: "analysis-resolution-disagreement",
      },
      cuts: decide.runCuts ?? 0,
      decisionCuts: decide.decisionCuts ?? 0,
    };
  },
};
