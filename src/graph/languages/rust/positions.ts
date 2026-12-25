// SPDX-License-Identifier: MIT
/**
 * Every offset a Rust file's facts hold, and their labels: the resolver's
 * positions are compared, never measured (no offset is added to or taken
 * from another), so any labelling that keeps their order and equality gives
 * the same answers. Surface positions get stable labels, a file-local
 * link's positions labels between them, so an edit that leaves a file's
 * surface unchanged up to offsets gives its surface facts the same labels.
 * The surface fingerprint (incremental.ts) walks the same fields.
 *
 * The fields: a symbol's range and `item:` key; a link's range and
 * `sourceKey`, and in its data `key`, `implKey`, `typeParameterOwner`,
 * `libraryAttributeStart`, the `localBinding` and `typeParameter` spans,
 * `macroArguments`, and in the `receiverExpr` and `argumentExpr` recipes
 * every `ik` and `o`; in the file's data each `start` of
 * `standardMacroScopes` and `opaqueAttributes`.
 */
import { LOCAL_CALLS } from "../../link-kinds.js";
import type { Json, ParseResult } from "../../types.js";

/** Link kinds read only within their file (incremental.ts). */
export const FILE_LOCAL_LINKS: ReadonlySet<string> = new Set([
  "calls",
  LOCAL_CALLS,
  "values",
  "types",
  "patterns",
  "implements",
]);

type Fields = Record<string, Json>;
const record = (value: unknown): Fields =>
  value && typeof value === "object" && !Array.isArray(value)
    ? (value as Fields)
    : {};

export const itemOffset = (key: unknown): number | undefined => {
  const match = typeof key === "string" ? /^item:(\d+)$/.exec(key) : null;
  return match ? Number(match[1]) : undefined;
};

/** What a walk does with each position: its replacement, given whether a surface fact holds it. */
export interface PositionMap {
  at: (offset: number, surface: boolean) => unknown;
  /** An `item:` key's replacement (other keys are kept). */
  key: (key: string, offset: number, surface: boolean) => unknown;
}

/** A copy of `result` with every position replaced (the file symbol's range is kept). */
export function mapPositions(
  result: ParseResult,
  map: PositionMap,
): ParseResult {
  const at = (value: Json | undefined, surface: boolean) =>
    typeof value === "number" ? (map.at(value, surface) as Json) : value;
  const key = (value: Json | undefined | null, surface: boolean) => {
    const offset = itemOffset(value);
    return offset === undefined
      ? value
      : (map.key(value as string, offset, surface) as Json);
  };
  const span = (value: Json | undefined, surface: boolean) => {
    const fields = record(value);
    return value === undefined
      ? value
      : {
          ...fields,
          start: at(fields.start, surface)!,
          end: at(fields.end, surface)!,
        };
  };
  const recipe = (
    value: Json | undefined,
    surface: boolean,
  ): Json | undefined => {
    if (Array.isArray(value)) return value.map((v) => recipe(v, surface)!);
    if (!value || typeof value !== "object") return value;
    const out: Fields = {};
    for (const [name, field] of Object.entries(value))
      out[name] =
        name === "ik"
          ? key(field, surface)!
          : name === "o"
            ? at(field, surface)!
            : recipe(field, surface)!;
    return out;
  };
  const linkData = (value: Json | undefined, surface: boolean) => {
    if (value === undefined) return value;
    const fields = record(value);
    const out: Fields = { ...fields };
    for (const name of ["key", "implKey", "typeParameterOwner"])
      if (name in fields) out[name] = key(fields[name], surface)!;
    if ("libraryAttributeStart" in fields)
      out.libraryAttributeStart = at(fields.libraryAttributeStart, surface)!;
    for (const name of ["localBinding", "typeParameter"])
      if (name in fields) out[name] = span(fields[name], surface)!;
    if (Array.isArray(fields.macroArguments))
      out.macroArguments = fields.macroArguments.map((v) => at(v, surface)!);
    for (const name of ["receiverExpr", "argumentExpr"])
      if (name in fields) out[name] = recipe(fields[name], surface)!;
    return out;
  };
  const data = record(result.data);
  const starts = (name: string) =>
    Array.isArray(data[name])
      ? {
          [name]: data[name].map((entry) => {
            const fields = record(entry);
            return "start" in fields
              ? { ...fields, start: at(fields.start, true)! }
              : entry;
          }),
        }
      : {};
  return {
    ...result,
    symbols: result.symbols.map((symbol) =>
      symbol.key === "file"
        ? symbol
        : {
            ...symbol,
            key: key(symbol.key, true) as string,
            range: span(symbol.range as unknown as Json, true) as never,
          },
    ),
    links: result.links.map((link) => {
      const surface = !FILE_LOCAL_LINKS.has(link.kind);
      return {
        ...link,
        range: span(link.range as unknown as Json, surface) as never,
        sourceKey: key(link.sourceKey, surface) as string | null,
        ...(link.data === undefined
          ? {}
          : { data: linkData(link.data, surface)! }),
      };
    }),
    ...(result.data === undefined
      ? {}
      : {
          data: {
            ...data,
            ...starts("standardMacroScopes"),
            ...starts("opaqueAttributes"),
          },
        }),
  };
}

/** Labels between two surface positions: at most this many local ones fit. */
export const LABEL_GAP = 2 ** 20;

/**
 * The file's facts with every position labelled (see above), and the raw
 * offset of each label; undefined when one gap holds more local positions
 * than fit, so the file keeps its raw offsets (nothing is compared across
 * files, and no label is reused for it).
 */
export interface Labels {
  result: ParseResult;
  /** Each label's raw offset. */
  raw: ReadonlyMap<number, number>;
  /** Another record of the same file (its stored one) labelled alike. */
  apply: (other: ParseResult) => ParseResult;
}
export function labelPositions(result: ParseResult): Labels | undefined {
  const surface = new Set<number>(),
    local = new Set<number>();
  const collect: PositionMap = {
    at: (offset, onSurface) => {
      (onSurface ? surface : local).add(offset);
      return offset;
    },
    key: (value, offset, onSurface) => {
      (onSurface ? surface : local).add(offset);
      return value;
    },
  };
  mapPositions(result, collect);
  const ranks = [...surface].sort((a, b) => a - b);
  const label = new Map<number, number>();
  ranks.forEach((offset, rank) => label.set(offset, (rank + 1) * LABEL_GAP));
  // Local positions by the gap they fall in (the surface positions below them).
  let gap = 0,
    inGap = 0;
  for (const offset of [...local]
    .filter((o) => !surface.has(o))
    .sort((a, b) => a - b)) {
    let below = gap;
    while (below < ranks.length && ranks[below]! < offset) below++;
    if (below !== gap) {
      gap = below;
      inGap = 0;
    }
    if (++inGap >= LABEL_GAP) return undefined;
    label.set(offset, gap * LABEL_GAP + inGap);
  }
  const raw = new Map<number, number>();
  for (const [offset, value] of label) raw.set(value, offset);
  const relabel: PositionMap = {
    at: (offset) => label.get(offset) ?? offset,
    key: (value, offset) =>
      label.has(offset) ? `item:${label.get(offset)!}` : value,
  };
  const labelled = mapPositions(result, relabel);
  // The file symbol spans every label, as it spans the whole text.
  const whole = { start: 0, end: (ranks.length + 1) * LABEL_GAP };
  return {
    result: {
      ...labelled,
      symbols: labelled.symbols.map((symbol) =>
        symbol.key === "file" ? { ...symbol, range: whole } : symbol,
      ),
    },
    raw,
    apply: (other) => mapPositions(other, relabel),
  };
}
