// SPDX-License-Identifier: MIT
/**
 * C-36: one edited file whose facts only moved (a comment, blank lines).
 * When every fact of the file is the same up to offset ranks, a full
 * analysis meets the same lookups in the same order as the stored one did
 * (index-phases.ts, scopedAnalysis), so every file's analysis and every
 * decision is the stored one, with the edited file's positions moved. The
 * edited file's new record is then its new parse with the stored analysis
 * annotations, and its decisions are the stored ones, read back from the
 * store: nothing is analysed or resolved again.
 *
 * Both are checked before they stand: the rebuilt record must fingerprint
 * as the stored one (rustFingerprint, every fact up to offset ranks), and
 * the decisions read back must give the digest the analysis recorded
 * (decisionDigest). The analysis adds only offset-free values (conditions,
 * open-link reasons and targets, receiver typing, the file symbol's crate),
 * listed below. A derived link is emitted again with the key it recorded
 * (resolve-common.ts keyed) and its range moved by rank. Any other
 * difference, or a toolchain record, leaves the file to the analysis.
 */
import type {
  AddedLink,
  GraphLibrary,
  GraphLink,
  Json,
  LibraryTarget,
  LinkResolution,
  ParseResult,
} from "../../types.js";
import { decisionDigest, rustFingerprint } from "./incremental.js";

type Fields = Record<string, Json>;
const fields = (value: unknown): Fields =>
  value && typeof value === "object" && !Array.isArray(value)
    ? (value as Fields)
    : {};

/** Link data the analysis writes (index-input.ts EARLIER_LINK_FACTS, conditions). */
const LINK_ANALYSIS = new Set([
  "conditions",
  "targets",
  "targetCount",
  "uncertainty",
  "assumes",
  "cause",
  "opaqueAttributes",
  "receiverTyping",
]);
/** Symbol data the analysis writes, with the file symbol's crate (analysisInput). */
const SYMBOL_ANALYSIS = new Set([
  "conditions",
  "underOpaqueAttribute",
  "opaqueAttributes",
  "unitKind",
  "crateName",
  "targetKind",
  "edition",
  "manifest",
  "workspace",
]);
/** File data the analysis writes. */
const FILE_ANALYSIS = new Set(["decisions"]);
/** A toolchain run's records: such a file is left to the analysis. */
const TOOLCHAIN = /^(toolchain|tc)/;

/**
 * `stored` data with every value the parse gives taken from `parsed`, in
 * `stored`'s key order; undefined when the two hold different parse keys.
 */
function merged(
  stored: Json | undefined,
  parsed: Json | undefined,
  analysis: ReadonlySet<string>,
): Json | undefined | null {
  if (stored === undefined && parsed === undefined) return undefined;
  const old = fields(stored),
    now = fields(parsed);
  const own = (data: Fields) =>
    Object.keys(data)
      .filter((key) => !analysis.has(key))
      .sort()
      .join("\u0000");
  if (
    own(old) !== own(now) ||
    Object.keys(old).some((key) => TOOLCHAIN.test(key))
  )
    return null;
  const out: Fields = {};
  for (const key of Object.keys(old))
    out[key] = analysis.has(key) ? old[key]! : now[key]!;
  return out;
}

/**
 * The edited file's record after an edit that only moved its facts: its new
 * parse with the stored record's analysis; undefined when anything else
 * differs.
 */
export function movedRecord(
  stored: ParseResult,
  parsed: ParseResult,
): ParseResult | undefined {
  if (
    stored.status !== "clean" ||
    parsed.status !== "clean" ||
    stored.symbols.length !== parsed.symbols.length ||
    stored.links.length !== parsed.links.length ||
    typeof fields(stored.data).decisions !== "string"
  )
    return undefined;
  const data = merged(stored.data, parsed.data, FILE_ANALYSIS);
  if (data === null) return undefined;
  const symbols = parsed.symbols.map((symbol, i) => {
    const d = merged(stored.symbols[i]!.data, symbol.data, SYMBOL_ANALYSIS);
    return d === null
      ? null
      : { ...symbol, ...(d === undefined ? {} : { data: d }) };
  });
  const links = parsed.links.map((link, i) => {
    const d = merged(stored.links[i]!.data, link.data, LINK_ANALYSIS);
    return d === null
      ? null
      : { ...link, ...(d === undefined ? {} : { data: d }) };
  });
  if (symbols.includes(null) || links.includes(null)) return undefined;
  const record: ParseResult = {
    ...parsed,
    symbols: symbols as ParseResult["symbols"],
    links: links as ParseResult["links"],
    ...(data === undefined ? {} : { data }),
  };
  const before = rustFingerprint(stored, "all");
  return before !== undefined && before === rustFingerprint(record, "all")
    ? record
    : undefined;
}

/** A stored library target as the decision named it (identity.ts libraryTarget). */
const target = (stored: GraphLibrary): LibraryTarget => ({
  ecosystem: stored.ecosystem,
  unit: stored.unit,
  ...(stored.symbol === undefined ? {} : { symbol: stored.symbol }),
  ...(stored.version === undefined
    ? {}
    : { version: stored.version, versionSource: stored.versionSource! }),
  evidence: stored.evidence,
});

/** A stored link's decision, as the resolve phase gave it. */
function stored(link: GraphLink) {
  const libraries = (link.libraries ?? []).map(target);
  if (link.resolution === "library") return { library: libraries[0]! };
  if (
    link.resolution === "resolved" &&
    (link.candidates.length || libraries.length)
  )
    return {
      candidateIds: link.candidates.map((candidate) => candidate.id),
      ...(libraries.length ? { libraries } : {}),
    };
  return link.resolution === "resolved" && link.targetId !== null
    ? { targetId: link.targetId }
    : undefined;
}

/**
 * The decisions the store holds for one file: its parsed links' and the
 * links derived in it, each emitted again with its recorded key and its
 * range moved (`move`); undefined when a derived link has no recorded key
 * or an offset the file's facts do not hold.
 */
export function storedDecisions(
  links: readonly GraphLink[],
  move: (offset: number) => number | undefined,
): { resolutions: LinkResolution[]; derived: AddedLink[] } | undefined {
  const resolutions: LinkResolution[] = [];
  const derived: AddedLink[] = [];
  for (const link of links) {
    const decision = stored(link);
    if (link.origin === "parse") {
      resolutions.push({
        linkId: link.id,
        ...(decision ?? { targetId: null }),
      });
      continue;
    }
    const key = fields(link.data).derivedKey;
    const start = move(link.range.start),
      end = move(link.range.end);
    if (typeof key !== "string" || start === undefined || end === undefined)
      return undefined;
    derived.push({
      key,
      file: link.file,
      sourceId: link.sourceId,
      kind: link.kind,
      targetName: link.targetName,
      range: { start, end },
      ...(link.data === undefined ? {} : { data: link.data }),
      ...decision,
    });
  }
  return { resolutions, derived };
}

/** Whether `decisions` are the ones the stored record's digest names. */
export function sameDecisions(
  record: ParseResult,
  decisions: { resolutions: LinkResolution[]; derived: AddedLink[] },
): boolean {
  return (
    fields(record.data).decisions ===
    decisionDigest(record, decisions.resolutions, decisions.derived)
  );
}
