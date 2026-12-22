// SPDX-License-Identifier: MIT
// Calls written in a macro invocation's arguments, read as a format-style
// argument list without expanding the macro (R1-K).
import type { SyntaxNode as Node } from "../../syntax-tree.js";
import {
  FIRST_PIECE_ONLY,
  inner,
  invocations,
  isGroup,
  ITEM_WORDS,
  opens,
  pathEndingAt,
  pieces,
  standardFormatName,
  word,
} from "./macro-rules-tokens.js";
import { semicolonPieces } from "./std-macro-table.js";

/** Tokens that make an argument's names or call syntax unreadable without parsing. */
const ARGUMENT_HAZARDS = new Set([
  ...ITEM_WORDS,
  "let",
  "match",
  "for",
  "while",
  "loop",
  "async",
  "move",
  "|",
  "||",
  "=>",
  "$",
  "'",
  "#",
  "yield",
]);

export type ArgumentCall = {
  /** Path call: written path segments. Method call: receiver and method. */
  path?: string[];
  method?: string;
  /** Simple receiver token (identifier or `self`), when the receiver is one. */
  receiver?: Node;
  /** Otherwise the receiver chain's tokens, head first. */
  chain?: Node[];
  /** Text range of the callee as written (path, or receiver chain + method). */
  start: number;
  end: number;
  /** Node anchoring scope and binding lookups. */
  anchor: Node;
  argumentCount: number;
  /** Start offsets of the invocations' macro names, outermost first. */
  macros: number[];
  /** Macro names of those invocations, as written. */
  macroNames: string[];
};

const hazardous = (seq: Node[]): boolean =>
  seq.some(
    (n) =>
      ARGUMENT_HAZARDS.has(word(n)) ||
      n.type === "metavariable" ||
      n.type === "lifetime" ||
      ((isGroup(n) || n.type === "token_repetition") && hazardous(inner(n))),
  );

/**
 * Calls written in a macro invocation's arguments, read as a format-style
 * argument list: pieces separated by `,` (and `;` for `vec!`), each an
 * expression or `name = expression`. Pieces with closures, bindings, items,
 * labels or metavariables are skipped whole. Calls inside nested invocations
 * are read only for the standard format macros.
 */
export function argumentCalls(invocation: {
  name: string;
  nameNode: Node;
  group: Node;
}): ArgumentCall[] {
  const out: ArgumentCall[] = [];
  const read = (
    name: string,
    group: Node,
    macros: number[],
    macroNames: string[],
  ) => {
    const std = standardFormatName(name);
    let ps = pieces(inner(group), !!std && semicolonPieces.has(std));
    if (std && FIRST_PIECE_ONLY.has(std)) ps = ps.slice(0, 1);
    // Unknown macros are read the same way, but only when every piece is a
    // plain expression list; the resolver marks those links unverified.
    for (let piece of ps) {
      if (
        piece.length >= 2 &&
        piece[0]!.type === "identifier" &&
        piece[1]!.type === "="
      )
        piece = piece.slice(2);
      if (!piece.length || hazardous(piece)) continue;
      scan(piece, macros, macroNames);
    }
  };
  const scan = (seq: Node[], macros: number[], macroNames: string[]) => {
    const nestedGroups = new Set<Node["id"]>();
    for (const { call } of invocations(seq)) {
      nestedGroups.add(call.group.id);
      if (standardFormatName(call.name))
        read(
          call.name,
          call.group,
          [...macros, call.node.startIndex],
          [...macroNames, call.name],
        );
    }
    for (let i = 0; i < seq.length; i++) {
      const n = seq[i]!;
      if (!isGroup(n) || nestedGroups.has(n.id)) continue;
      // A block in the arguments that invokes any macro directly may have
      // items defined in it by that macro: its names are not read (R1-K).
      if (opens(n, "{") && invocations(inner(n)).length) continue;
      scan(inner(n), macros, macroNames);
      if (!opens(n, "(")) continue;
      const path = pathEndingAt(seq, i - 1);
      if (!path || path.segments.some((s) => s.startsWith("$"))) continue;
      const before = seq[path.start - 1];
      const argumentCount = pieces(inner(n), false).filter(
        (p) => p.length,
      ).length;
      const first = path.nodes.find((x) => x.type !== "::")!;
      const last = path.nodes.at(-1)!;
      if (before?.type === "." && path.segments.length === 1) {
        // Method call: find the start of the receiver chain.
        const j = path.start - 2;
        const receiverEnd = seq[j];
        if (!receiverEnd) continue;
        let k = j;
        for (;;) {
          const t = seq[k];
          if (!t) break;
          if (isGroup(t) && (opens(t, "(") || opens(t, "["))) {
            k--;
            continue;
          }
          if (t.type === "?") {
            k--;
            continue;
          }
          if (["identifier", "self", "integer_literal"].includes(t.type)) {
            if (seq[k - 1]?.type === "." || seq[k - 1]?.type === "::") {
              k -= 2;
              continue;
            }
            break;
          }
          k = -1;
          break;
        }
        if (k < 0 || !seq[k]) continue;
        const head = seq[k]!;
        const simple =
          k === j && ["identifier", "self"].includes(receiverEnd.type);
        out.push({
          method: word(last),
          ...(simple
            ? { receiver: receiverEnd }
            : { chain: seq.slice(k, j + 1) }),
          start: head.startIndex,
          end: last.endIndex,
          anchor: simple ? receiverEnd : last,
          argumentCount,
          macros,
          macroNames,
        });
        continue;
      }
      // `name!(…)` never reaches here (its group follows `!`), so a `!` or
      // `>` before a path is negation or comparison: still a call.
      if (before && (before.type === "." || ITEM_WORDS.has(word(before))))
        continue;
      out.push({
        path: path.segments,
        start: (path.nodes[0]!.type === "::" ? path.nodes[0]! : first)
          .startIndex,
        end: last.endIndex,
        anchor: first,
        argumentCount,
        macros,
        macroNames,
      });
    }
  };
  read(
    invocation.name,
    invocation.group,
    [invocation.nameNode.startIndex],
    [invocation.name],
  );
  return out;
}
