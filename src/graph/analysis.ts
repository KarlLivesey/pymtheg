// SPDX-License-Identifier: MIT
import {
  addedLinkId,
  compare,
  libraryTarget,
  parsedLinkIds,
  validateResult,
} from "./identity.js";
import type {
  DecidedFiles,
  GraphFile,
  GraphLink,
  GraphSymbol,
  Json,
  LinkResolution,
  ResolutionResult,
  SymbolReference,
} from "./types.js";

/** Decisions by file as decisions by link id, for a store that has the files. */
export function decidedByLink(
  projectId: string,
  module: string,
  { decided, links }: DecidedFiles,
): ResolutionResult {
  const resolutions: LinkResolution[] = [];
  for (const [path, decisions] of decided) {
    const linkId = parsedLinkIds(projectId, module, path);
    decisions.forEach((decision, index) => {
      if (decision) resolutions.push({ ...decision, linkId: linkId(index) });
    });
  }
  return { resolutions, links };
}

export function decideLink(
  link: GraphLink,
  decision: LinkResolution | undefined,
  symbols: readonly GraphSymbol[],
): GraphLink {
  return applyDecision(linkDecider(symbols), link, decision);
}
/** Internal per-pass lookup; callers of decideLink retain its original signature. */
export interface LinkDecider {
  readonly byId: ReadonlyMap<string, SymbolReference>;
  /** Whether a path is a clean manifest/lockfile context file in the snapshot. */
  readonly versionSource: (path: string) => boolean;
  readonly missingLinkReason: string | undefined;
}
export function linkDecider(
  symbols: readonly SymbolReference[],
  versionSource: (path: string) => boolean = () => false,
  missingLinkReason?: string,
): LinkDecider {
  return {
    byId: new Map(symbols.map((symbol) => [symbol.id, symbol])),
    versionSource,
    missingLinkReason,
  };
}
export function applyDecision(
  decider: LinkDecider,
  link: GraphLink,
  decision: LinkResolution | undefined,
): GraphLink {
  const target = (id: string) => {
    const value = decider.byId.get(id);
    if (!value || value.status === "failed")
      throw Error("Invalid or failed link target");
    return value;
  };
  const next: GraphLink = {
    ...link,
    targetId: null,
    targetStatus: null,
    candidates: [],
    resolution: "unresolved",
  };
  delete next.libraries;
  if (decision?.data !== undefined) next.data = decision.data;
  if (!decision)
    return explainOpenLink(
      settleLibraryOffer(withdrawToolchain(next)),
      decider.missingLinkReason,
    );
  if (decision.library !== undefined) {
    if (
      decision.targetId !== undefined ||
      decision.candidateIds !== undefined ||
      decision.libraries !== undefined
    )
      throw Error("A library target excludes other targets");
    next.libraries = [
      libraryTarget(decision.library, true, decider.versionSource),
    ];
    next.resolution = "library";
  } else if (decision.candidateIds !== undefined) {
    // Every member of a resolved set is a target: library members need
    // definite evidence, as a single library target does.
    const libraries = (decision.libraries ?? []).map((item) =>
      libraryTarget(item, true, decider.versionSource),
    );
    const libraryIds = new Set(libraries.map((item) => item.id));
    if (
      decision.targetId !== undefined ||
      decision.candidateIds.length + libraries.length < 2 ||
      new Set(decision.candidateIds).size !== decision.candidateIds.length ||
      libraryIds.size !== libraries.length
    )
      throw Error(
        "A target set must contain at least two distinct targets, without a single target",
      );
    next.candidates = [...decision.candidateIds]
      .sort(compare)
      .map((id) => ({ id, status: target(id).status }));
    if (libraries.length)
      next.libraries = libraries.sort((a, b) => compare(a.id, b.id));
    next.resolution = "resolved";
  } else if (decision.libraries !== undefined)
    throw Error("Library set members need candidateIds");
  else if (decision.targetId !== null && decision.targetId !== undefined) {
    const symbol = target(decision.targetId);
    next.targetId = symbol.id;
    next.targetStatus = symbol.status;
    next.resolution = "resolved";
  }
  return explainOpenLink(
    settleLibraryOffer(withdrawToolchain(next)),
    decider.missingLinkReason,
  );
}
/**
 * A toolchain record that names a target (C-43: `data.toolchain.target`)
 * stands only on a link stored with that target. Where the resolution kept
 * another answer (a source-only library target, say), the record goes, so
 * the link is not counted as decided by the route; `toolchainOutcome`
 * says why.
 */
function withdrawToolchain(link: GraphLink): GraphLink {
  const d = link.data as Record<string, unknown> | null | undefined;
  const record = d?.toolchain as Record<string, unknown> | undefined;
  if (!d || record?.origin !== "toolchain" || typeof record.target !== "string")
    return link;
  if (link.targetId === record.target) {
    // Taken: the open link's data the record lists goes now, and the list
    // with it (the record keeps its other fields, in order).
    return clearToolchainData(link, "toolchain", record);
  }
  const { toolchain: _withdrawn, ...data } = d;
  void _withdrawn;
  link.data = { ...data, toolchainOutcome: "kept:source-only" };
  return link;
}
/** Clear open facts only after the stored target accepts the offer. */
function clearToolchainData(
  link: GraphLink,
  key: "toolchain" | "toolchainLibrary",
  record: Record<string, unknown>,
): GraphLink {
  if (!Array.isArray(record.clears)) return link;
  const { clears, ...kept } = record;
  const data = { ...(link.data as Record<string, unknown>), [key]: kept };
  for (const name of clears) if (typeof name === "string") delete data[name];
  link.data = data as Json;
  return link;
}
/**
 * D24: a library answer the route offered (`data.toolchainLibrary`) stays
 * on the link only when the stored target is that answer (its evidence is
 * `toolchain-declaring-path`). Otherwise the offer goes and
 * `toolchainOutcome` says why, so a link the route did not decide stores
 * its route-off data exactly apart from that one field:
 * - `library:agrees`: the stored library target has the identical key;
 * - `library:kept-other-key`: a source-only library target under another key;
 * - `library:kept-checkout`: a source-only checkout target;
 * - `library:kept-set`: a set of several targets without the identical one;
 * - `library:not-applied`: anything else (no stored answer).
 */
function settleLibraryOffer(link: GraphLink): GraphLink {
  const d = link.data as Record<string, unknown> | null | undefined;
  const offer = (d?.toolchainLibrary as { library?: unknown } | undefined)
    ?.library as
    | { ecosystem?: string; unit?: string; symbol?: string }
    | undefined;
  if (!d || !offer) return link;
  const stored = link.libraries?.[0];
  if (
    link.resolution === "library" &&
    stored?.evidence === "toolchain-declaring-path"
  )
    return clearToolchainData(
      link,
      "toolchainLibrary",
      d.toolchainLibrary as Record<string, unknown>,
    );
  const same =
    link.resolution === "library" &&
    stored !== undefined &&
    stored.ecosystem === offer.ecosystem &&
    stored.unit === offer.unit &&
    (stored.symbol ?? "") === (offer.symbol ?? "");
  const outcome = same
    ? "library:agrees"
    : link.resolution === "library"
      ? "library:kept-other-key"
      : link.resolution === "resolved"
        ? link.targetId === null
          ? "library:kept-set"
          : "library:kept-checkout"
        : "library:not-applied";
  const { toolchainLibrary: _offer, ...data } = d;
  void _offer;
  link.data = { ...data, toolchainOutcome: outcome };
  return link;
}
function explainOpenLink(
  link: GraphLink,
  reason: string | undefined,
): GraphLink {
  if (!reason || link.origin !== "parse") return link;
  const d = link.data;
  if (d !== undefined && (!d || typeof d !== "object" || Array.isArray(d)))
    throw Error("A missing link reason requires object link data");
  if (
    link.resolution === "resolved" ||
    (link.resolution === "library" && link.libraries?.[0]?.symbol)
  ) {
    if (d?.uncertainty === reason) {
      const { uncertainty: _previous, ...data } = d;
      void _previous;
      link.data = data;
    }
  } else if (!d?.uncertainty && !d?.reason) {
    link.data = { ...d, uncertainty: reason };
  }
  return link;
}
/**
 * The symbol ids a result names. A malformed result gives none: validation
 * then reads every symbol and reports the result in its own order.
 */
export function referencedSymbols(
  result: ResolutionResult,
): Set<string> | undefined {
  const ids = new Set<string>();
  try {
    for (const decision of [...result.resolutions, ...result.links]) {
      if (decision.targetId) ids.add(decision.targetId);
      for (const id of decision.candidateIds ?? []) ids.add(id);
    }
    for (const link of result.links) if (link.sourceId) ids.add(link.sourceId);
  } catch {
    return undefined;
  }
  return ids;
}
/** Pure validation before storage writes; module mistakes cannot be confused with backend errors. */
export function resolutionFacts(
  projectId: string,
  module: string,
  result: ResolutionResult,
  /** A stored file by path. Read only for files that receive added links. */
  fileOf: (path: string) => GraphFile | undefined,
  symbols: readonly SymbolReference[],
  existing: readonly GraphLink[],
  /** Whether a path is a clean context file in the snapshot (library versions). */
  versionSource: (path: string) => boolean = () => false,
): GraphLink[] {
  const links = existing.filter(
    (link) => link.module === module && link.origin === "parse",
  );
  const linkIds = new Set(links.map((link) => link.id));
  const decider = linkDecider(symbols, versionSource, result.missingLinkReason);
  const symbolsById = new Map(symbols.map((symbol) => [symbol.id, symbol]));
  /** Per file with added links: what validation needs, not the whole record. */
  interface Checked {
    path: string;
    text: string;
    status: GraphFile["result"]["status"];
    symbols: Map<string, GraphFile["result"]["symbols"][number]>;
  }
  const checked = new Map<string, Checked | undefined>();
  const fileFor = (path: string): Checked | undefined => {
    if (checked.has(path)) return checked.get(path);
    const file = fileOf(path);
    let entry: Checked | undefined;
    if (file?.module === module) {
      // Stored files were validated when written; this re-check is cheap insurance.
      if (file.result.status !== "failed")
        validateResult(file.text, { ...file.result, links: [] });
      entry = {
        path: file.path,
        text: file.text,
        status: file.result.status,
        symbols: new Map(
          file.result.symbols.map((symbol) => [symbol.key, symbol]),
        ),
      };
    }
    checked.set(path, entry);
    return entry;
  };
  const decisions = new Map<string, LinkResolution>();
  for (const decision of result.resolutions) {
    if (decisions.has(decision.linkId) || !linkIds.has(decision.linkId))
      throw Error("Invalid, duplicate or foreign link resolution");
    decisions.set(decision.linkId, decision);
  }
  const output = links.map((link) =>
    applyDecision(decider, link, decisions.get(link.id)),
  );
  const keys = new Set<string>();
  for (const added of result.links) {
    const file = fileFor(added.file);
    const source =
      added.sourceId === null ? undefined : symbolsById.get(added.sourceId);
    const identity = JSON.stringify([added.file, added.key]);
    if (
      !file ||
      file.status === "failed" ||
      !added.key ||
      keys.has(identity) ||
      (added.sourceId !== null && (!source || source.file !== file.path))
    )
      throw Error("Invalid or duplicate added link origin/key");
    keys.add(identity);
    const draft = {
      sourceKey: source?.key ?? null,
      kind: added.kind,
      targetName: added.targetName,
      range: added.range,
      ...(added.data === undefined ? {} : { data: added.data }),
    };
    const localSource = source ? file.symbols.get(source.key) : undefined;
    validateResult(file.text, {
      status: "clean",
      diagnostics: [],
      symbols: localSource ? [localSource] : [],
      links: [draft],
    });
    const link: GraphLink = {
      ...draft,
      id: addedLinkId(projectId, module, file.path, added.key),
      file: file.path,
      module,
      origin: "analysis",
      sourceId: added.sourceId,
      targetId: null,
      targetStatus: null,
      sourceStatus: file.status,
      candidates: [],
      resolution: "unresolved",
    };
    if (
      [added.candidateIds, added.targetId, added.library].filter(
        (item) => item !== undefined,
      ).length > 1 ||
      (added.libraries !== undefined && added.candidateIds === undefined)
    )
      throw Error("Added link cannot have definite and candidate targets");
    const decision: LinkResolution =
      added.candidateIds !== undefined
        ? {
            linkId: link.id,
            candidateIds: added.candidateIds,
            ...(added.libraries === undefined
              ? {}
              : { libraries: added.libraries }),
          }
        : added.library !== undefined
          ? { linkId: link.id, library: added.library }
          : { linkId: link.id, targetId: added.targetId ?? null };
    output.push(applyDecision(decider, link, decision));
  }
  return output.sort((a, b) => compare(a.id, b.id));
}
