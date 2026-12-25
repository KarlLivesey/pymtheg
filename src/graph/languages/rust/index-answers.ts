// SPDX-License-Identifier: MIT
// The toolchain's answers (C-43, D24), applied to the source-only decisions.
import type { Json, LibraryTarget, LinkResolution } from "../../types.js";

/**
 * The resolutions with the toolchain's answers recorded on the links applied
 * where the source-only answer is still open.
 */
export function withToolchainAnswers(
  links: readonly { id: string; data?: Json | undefined }[],
  source: readonly LinkResolution[],
): LinkResolution[] {
  let resolutions = [...source];
  // C-43: the toolchain's answer, where the source-only one is still open:
  // a checkout target, or (D24) a library target.
  const upgraded = new Map<string, LinkResolution>();
  /** Those that come before the source's library answer (index-toolchain.ts). */
  const closer = new Set<string>();
  for (const link of links) {
    const record = (link.data as { toolchain?: Record<string, Json> })
      ?.toolchain;
    if (record?.origin !== "toolchain" || record.from === "definite") continue;
    if (typeof record.target === "string")
      upgraded.set(link.id, { linkId: link.id, targetId: record.target });
    if (record.from === "library") closer.add(link.id);
  }
  // D24: library answers the analysis offered, applied where the final
  // source-only answer is open: unresolved, or a candidate set that already
  // holds the identical library target. A source-only checkout or library
  // target stays. The stored target's evidence records the decision.
  const offered = new Map<string, LibraryTarget>();
  for (const link of links) {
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
      return r.candidateIds ||
        (!r.targetId && (!r.library || closer.has(r.linkId)))
        ? answer
        : r;
    });
    for (const [linkId, answer] of upgraded)
      if (!seen.has(linkId)) resolutions.push(answer);
  }
  return resolutions;
}
