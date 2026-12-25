// SPDX-License-Identifier: MIT
/** What a run of the resolver remarks of links and symbols, and a file's record with it. */
import type { GraphLink, GraphSymbol, Json, ParseResult } from "../../types.js";
import type { Remarks } from "./kept-decisions.js";
import { macroScopeAssumption } from "./macro-scope.js";
import type { resolveRust } from "./resolve.js";

const TARGET_HINT_LIMIT = 16;

type Arguments = Parameters<typeof resolveRust>;
/** The resolver's callbacks (its second to eighth argument) that fill `remarks`. */
export function remarkCallbacks(
  remarks: Remarks,
): [
  NonNullable<Arguments[1]>,
  NonNullable<Arguments[2]>,
  NonNullable<Arguments[3]>,
  undefined,
  undefined,
  NonNullable<Arguments[6]>,
  NonNullable<Arguments[7]>,
] {
  const { unknown, presence, conditions, notes, assumedScope, moduleChain } =
    remarks;
  return [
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
      if (modules.length) moduleChain.set(symbol.id, modules);
    },
    (link, gates) => conditions.set(link.id, gates),
    undefined,
    undefined,
    (link, extra) => notes.set(link.id, extra),
    (link, assumed) => {
      unknown.delete(link.id);
      if (assumed) assumedScope.set(link.id, true);
    },
  ];
}

/** The record's result with what was remarked of its symbols and links. */
export function withRemarks(
  result: ParseResult,
  facts: { symbols: readonly GraphSymbol[]; links: readonly GraphLink[] },
  { unknown, presence, conditions, notes, assumedScope }: Remarks,
): ParseResult {
  const symbols = result.symbols.map((symbol, j) => {
    const { id } = facts.symbols[j]!,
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
  const links = result.links.map((l, j) => {
    const { id } = facts.links[j]!,
      u = unknown.get(id),
      gates = conditions.get(id),
      note = notes.get(id);
    if (gates)
      l = {
        ...l,
        data: { ...(l.data as Record<string, Json>), conditions: gates },
      };
    if (note)
      l = { ...l, data: { ...(l.data as Record<string, Json>), ...note } };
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
  return { ...result, symbols, links };
}
