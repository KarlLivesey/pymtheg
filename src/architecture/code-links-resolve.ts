// SPDX-License-Identifier: MIT
/** Computes each stored link's state against the current graph. */
import type { PlanningRecords } from "./plan-entities.js";
import { linkReviewHash, reviewStillHolds } from "./plan-entity.js";
import { reviewSourceDigest } from "./code-links-fingerprint.js";
import type { GraphResponse } from "../graph/commands.js";
import type { GraphSymbol } from "../graph/types.js";
import {
  graphView,
  openGraph,
  sameIdentity,
  scoped,
  syncGraph,
  type GraphView,
} from "./code-links-graph.js";
import type {
  CodeLinkOptions,
  ResolvedCodeLink,
  StoredCodeLink,
  SymbolSummary,
} from "./code-links-types.js";
import * as graphStore from "../graph/store.js";

/** How to follow a suggestion in the CLI and over MCP; Studio offers it. */
export const relinkHint =
  " Suggestions are listed; if one is right, relink it with refresh --to (MCP: to).";

/** A linked symbol's summary with its doc comment, read beside the record's note. */
function withDoc(summary: SymbolSummary, symbol: GraphSymbol): SymbolSummary {
  const doc = (symbol.data as { doc?: unknown } | undefined)?.doc;
  return typeof doc === "string" ? { ...summary, doc } : summary;
}

export function resolveOne(
  link: StoredCodeLink,
  view: GraphView,
  failed: GraphResponse["failedFiles"],
  recordPresent: boolean,
  includeSourceDigest = false,
): ResolvedCodeLink {
  const ref = link.symbol;
  const base = {
    link,
    recordPresent,
    current: null,
    differs: [] as ResolvedCodeLink["differs"],
    suggestions: [] as SymbolSummary[],
    unverifiableFile: null,
    mayBeHiddenBy: [] as string[],
  };
  const current = (symbol: GraphSymbol) => ({
    current: withDoc(view.summarize(symbol), symbol),
    ...(includeSourceDigest
      ? {
          sourceDigest: reviewSourceDigest(
            symbol.id,
            view.text(symbol),
            view.fingerprint(symbol).attributes,
          ),
        }
      : {}),
  });
  const compare = (symbol: GraphSymbol) => {
    const now = view.fingerprintAs(symbol, link.fingerprint.basis);
    const differs: ResolvedCodeLink["differs"] = [];
    if ((now.attributes ?? "") !== (link.fingerprint.attributes ?? null))
      differs.push("attributes");
    if (now.signature !== link.fingerprint.signature) differs.push("signature");
    if (now.body !== link.fingerprint.body) differs.push("body");
    return differs;
  };
  const status = view.fileStatus(ref.path);
  // Not all of the file is in the graph: a partial one, or minified code.
  const partly = status && status.status !== "failed" ? status.reason : "";
  const inFile = view.inFile(ref.path);
  const here = inFile.filter((s) => sameIdentity(s, ref));
  let atPath =
    here.length === 1 ? here[0] : here.find((s) => s.ordinal === ref.ordinal);
  if (status && status.status === "failed")
    return {
      ...base,
      state: "unverifiable",
      unverifiableFile: { path: ref.path, reason: status.reason },
      message: `File ${ref.path} failed to parse (${status.reason}); the link cannot be checked.`,
    };
  const related =
    atPath || ref.language !== "typescript"
      ? here
      : inFile.filter(
          (symbol) =>
            scoped(symbol) &&
            symbol.kind === ref.kind &&
            symbol.name === ref.name,
        );
  if (
    (ref.scope &&
      related.length &&
      (!atPath ||
        !scoped(atPath) ||
        ((ref.scope.count !== 1 || here.length !== 1) &&
          view.fileHash(ref.path) !== ref.scope.fileHash))) ||
    (!ref.scope && related.some(scoped))
  )
    return {
      ...base,
      state: "ambiguous",
      suggestions: related.slice(0, 20).map((symbol) => view.summarize(symbol)),
      message: `The scope of ${ref.identity} in ${ref.path} cannot be identified from the recorded link. Choose the intended declaration explicitly.`,
    };
  // Same-identity siblings (Rust `#[cfg]` variants, overloads): identical
  // text proves the declaration; a position does not once the number of
  // siblings changed, so a different declaration is never reported as the
  // linked one having changed.
  if (here.length && (!atPath || compare(atPath).length)) {
    const identical = here.filter((s) => !compare(s).length);
    const recorded = ref.siblings;
    const siblingsChanged =
      recorded === undefined
        ? ref.ordinal >= here.length
        : recorded !== here.length && Math.max(recorded, here.length) > 1;
    if (identical.length === 1) atPath = identical[0];
    else if (siblingsChanged && partly)
      return {
        ...base,
        state: "unverifiable",
        unverifiableFile: { path: ref.path, reason: partly },
        message: `File ${ref.path} parsed only partially (${partly}) and its ${ref.identity} declarations changed in number; the link cannot be checked.`,
      };
    else if (siblingsChanged)
      return {
        ...base,
        state: "ambiguous",
        suggestions: here
          .slice(0, 20)
          .map((symbol) =>
            view.summarize(
              symbol,
              "same name and kind in the linked file; the linked declaration cannot be told apart",
            ),
          ),
        message: `${ref.path} now has ${here.length} ${ref.kind} ${ref.identity} declaration${here.length === 1 ? "" : "s"}${recorded === undefined ? "" : ` (${recorded} when linked)`} and none has the linked text, so the linked one cannot be identified. Choose the intended declaration explicitly.`,
      };
  }
  if (atPath) {
    const differs = compare(atPath);
    return {
      ...base,
      state: differs.length ? "changed" : "ok",
      ...current(atPath),
      differs,
      message: differs.length
        ? `Symbol ${ref.identity} changed (${differs.join(", ")}) since it was linked.`
        : `Symbol ${ref.identity} found unchanged.`,
    };
  }
  if (partly)
    return {
      ...base,
      state: "unverifiable",
      unverifiableFile: { path: ref.path, reason: partly },
      message: `File ${ref.path} parsed only partially (${partly}) and the symbol was not found in it; the link cannot be checked.`,
    };
  if (ref.macroCall && !here.length && view.writes(ref.path, ref.name)) {
    const reason =
      "only the Rust toolchain can say what a macro call declares, and the last index has no answer from it";
    return {
      ...base,
      state: "unverifiable",
      unverifiableFile: { path: ref.path, reason },
      message: `${ref.identity} in ${ref.path} cannot be checked: ${reason}. Run \`pymtheg graph index\` (over MCP, code_graph with action index) with the project trusted. If this stays, no macro call there declares ${ref.name} any more.`,
    };
  }
  // Not at its recorded path. Continuity must be established, never assumed
  // from a shared name: Go/TypeScript identities carry no package or file.
  const hidden = failed
    .filter((f) => f.language === ref.language || f.language === null)
    .map((f) => f.path);
  const named = view.named(ref.identity).filter((s) => sameIdentity(s, ref));
  const elsewhere = named.filter((s) => s.file !== ref.path);
  const partialHiding = [
    ...new Set(
      named
        .map((s) => s.file)
        .filter((p) => view.fileStatus(p)?.status === "partial"),
    ),
  ];
  const mayBeHiddenBy = [...new Set([...hidden, ...partialHiding])].sort();
  const suggestions: SymbolSummary[] = [];
  // Rename in place: same kind, identical body text in the linked file.
  if (link.fingerprint.body)
    for (const s of view.inFile(ref.path))
      if (
        s.module === ref.language &&
        s.kind === ref.kind &&
        view.fingerprintAs(s, link.fingerprint.basis).body ===
          link.fingerprint.body
      )
        suggestions.push(
          view.summarize(
            s,
            "same kind and identical body in the linked file (renamed?)",
          ),
        );
  const twins = link.twins ?? null;
  const twinPaths = new Set(twins?.map((t) => t.path) ?? []);
  const equalText = (s: GraphSymbol) => compare(s).length === 0;
  const fresh = elsewhere.filter((s) => !twinPaths.has(s.file));
  const sameText = fresh.filter(equalText);
  // Identical copies on record: occupancy of a path proves nothing about which
  // copy moved, so a move is never claimed for such a link.
  const identicalTwin = (twins ?? []).some(
    (t) =>
      t.fingerprint.signature === link.fingerprint.signature &&
      t.fingerprint.body === link.fingerprint.body &&
      (t.fingerprint.attributes ?? null) ===
        (link.fingerprint.attributes ?? null),
  );
  const recordedFileGone = status === null;
  // The symbol left its recorded file (deleted file, or moved out of a file
  // that remains) and its identical text appears at exactly one path that
  // held no same-identity symbol when the link was made.
  if (
    twins !== null &&
    !identicalTwin &&
    !here.length &&
    sameText.length === 1 &&
    !mayBeHiddenBy.length
  ) {
    const moved = sameText[0]!;
    return {
      ...base,
      state: "moved",
      ...current(moved),
      differs: ["path"],
      suggestions,
      message: `Symbol ${ref.identity} is now in ${moved.file} with identical text (${recordedFileGone ? `${ref.path} no longer exists` : `no longer in ${ref.path}`}). Not verified until refreshed.`,
    };
  }
  for (const s of elsewhere)
    suggestions.push(
      view.summarize(
        s,
        identicalTwin
          ? "identical copies existed when the link was made; cannot tell which one moved"
          : twinPaths.has(s.file)
            ? "a different symbol with the same name already existed here when the link was made"
            : !equalText(s)
              ? "same name in another file, different text"
              : here.length
                ? "identical text at another path, but same-name declarations remain in the linked file"
                : twins === null
                  ? "identical text at another path; this link has no record of same-name symbols at link time"
                  : mayBeHiddenBy.length
                    ? "identical text at another path; failed or partial files may hide another copy"
                    : "identical text at another path; not unique",
      ),
    );
  return {
    ...base,
    state: "missing",
    suggestions: suggestions.slice(0, 20),
    mayBeHiddenBy,
    message: `Symbol ${ref.identity} (${ref.kind}) was not found${status ? ` in ${ref.path}` : `; ${ref.path} is no longer indexed`}.${suggestions.length ? relinkHint : ""}${mayBeHiddenBy.length ? ` Failed or partial files may hide it: ${mayBeHiddenBy.join(", ")}.` : ""}`,
  };
}

/** Same-identity symbols in other files when a link is made or refreshed:
 * they can never become its move target. `null` when over the bound. */
export function recordTwins(
  view: GraphView,
  symbol: GraphSymbol,
): StoredCodeLink["twins"] {
  if (view.hasIncomplete(symbol.module)) return null;
  const twins = view
    .named(symbol.identity)
    .filter(
      (s) =>
        s.module === symbol.module &&
        s.kind === symbol.kind &&
        s.identity === symbol.identity &&
        s.file !== symbol.file,
    );
  if (twins.length > 1000) return null;
  return twins
    .map((s) => ({ path: s.file, fingerprint: view.fingerprint(s) }))
    .sort((a, b) => (a.path < b.path ? -1 : a.path > b.path ? 1 : 0));
}

export async function resolveAll(
  root: string,
  links: StoredCodeLink[],
  records: PlanningRecords,
  options: CodeLinkOptions & { includeSourceDigest?: boolean },
) {
  const { summary } = await syncGraph(root, options);
  const present = { has: (id: string) => !!records.get(id) };
  // The design side of a link: has its record changed since review?
  const withRecord = <T extends { link: StoredCodeLink }>(r: T) => {
    const current = records.get(r.link.record);
    return {
      ...r,
      recordChanged:
        r.link.reviewedRecordHash !== undefined &&
        current !== undefined &&
        !reviewStillHolds(r.link.reviewedRecordHash, current),
      ...(options.includeSourceDigest && current
        ? { recordDigest: linkReviewHash(current) }
        : {}),
    };
  };
  const graph = openGraph(root);
  if (!graph)
    return {
      graph: summary,
      resolved: links.map((link) =>
        withRecord({
          link,
          // Not indexed yet: the link cannot be checked; the code may be there.
          state: "unverifiable" as const,
          recordPresent: present.has(link.record),
          current: null,
          differs: [],
          suggestions: [],
          unverifiableFile: null,
          mayBeHiddenBy: [],
          message: "The code has not been indexed yet.",
        }),
      ),
    };
  try {
    return {
      graph: summary,
      resolved: graphStore.readCommandSnapshot(graph, () => {
        const view = graphView(graph, summary.failedFiles);
        return links.map((link) =>
          withRecord(
            resolveOne(
              link,
              view,
              summary.failedFiles,
              present.has(link.record),
              options.includeSourceDigest,
            ),
          ),
        );
      }),
    };
  } finally {
    graphStore.close(graph);
  }
}
