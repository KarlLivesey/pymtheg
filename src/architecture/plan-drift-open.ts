// SPDX-License-Identifier: MIT
/** Which unresolved graph links could be a planned connection.
 *
 * A planned connection between two records is `unconfirmed` rather than
 * `missing` only when an unresolved link in either record's code could be
 * it: a link of a kind that can show the planned kind, whose recorded
 * possible targets, or whose written name unless every target is recorded,
 * reach the other record's code. Any other unresolved link says nothing
 * about this connection. The name test is the one `command-possible.ts` uses for possible calls: the
 * last segment of the written name against a symbol's name. */
import { LOCAL_CALLS } from "../graph/link-kinds.js";
import { targetsListed } from "../graph/target-lists.js";
import type { GraphLink, GraphSymbol } from "../graph/types.js";

/** What an unresolved link records about where it may go. */
export interface OpenLink {
  kind: string;
  module: string;
  file: string;
  targetName: string;
  /** Recorded possible targets: symbol ids, or `file` and `key`. */
  hints: (string | { file: string; key: string })[];
  /** Whether those are all it can go to, or known not to be. */
  listed?: ReturnType<typeof targetsListed>;
  /** A resolved call of a trait's method, which may run an impl's. */
  dispatched?: true;
}

/** Why a planned connection is not said to be missing. */
export const openReason = (
  link: Pick<OpenLink, "kind" | "targetName" | "file" | "dispatched">,
): string =>
  link.dispatched || link.kind === LOCAL_CALLS
    ? `a call of ${link.targetName} in ${link.file} may run it`
    : `an unresolved ${link.kind} to ${link.targetName} in ${link.file}`;

/** A record's code, indexed for `couldReach`. */
export interface RecordCode {
  modules: Set<string>;
  names: Set<string>;
  /** File stems and folder names, for import specifiers. */
  places: Set<string>;
  ids: Set<string>;
  keys: Set<string>;
}

export function openLink(link: GraphLink): OpenLink {
  const data =
    link.data && typeof link.data === "object" && !Array.isArray(link.data)
      ? (link.data as Record<string, unknown>)
      : {};
  const hints = (Array.isArray(data.targets) ? data.targets : []).flatMap(
    (hint): OpenLink["hints"] => {
      if (typeof hint === "string") return [hint];
      if (hint && typeof hint === "object") {
        const { file, key } = hint as Record<string, unknown>;
        if (typeof file === "string" && typeof key === "string")
          return [{ file, key }];
      }
      return [];
    },
  );
  return {
    kind: link.kind,
    module: link.module,
    file: link.file,
    targetName: link.targetName,
    hints,
    listed: targetsListed(data),
  };
}

export function recordCode(symbols: Iterable<GraphSymbol>): RecordCode {
  const code: RecordCode = {
    modules: new Set(),
    names: new Set(),
    places: new Set(),
    ids: new Set(),
    keys: new Set(),
  };
  for (const symbol of symbols) {
    code.modules.add(symbol.module);
    code.names.add(symbol.name);
    code.ids.add(symbol.id);
    code.keys.add(`${symbol.file}\0${symbol.key}`);
    const parts = symbol.file.split("/");
    code.places.add(parts.at(-1)!.replace(/\.[^.]*$/, ""));
    if (parts.length > 1) code.places.add(parts.at(-2)!);
  }
  return code;
}

/** The planned kinds an unresolved link of `kind` could show (see
 * `connectionKinds`; a reference may be to a type). */
const shows: Record<string, string[]> = {
  calls: ["calls"],
  // What is passed in, or held in a local, may be the other's function.
  [LOCAL_CALLS]: ["calls"],
  types: ["uses-type"],
  references: ["uses-type"],
  imports: ["imports"],
  extends: ["extends"],
  embeds: ["extends"],
  implements: ["implements"],
  contains: ["part-of"],
  receiver: ["part-of"],
};

/** The last segment of a written name, without generic arguments; empty
 * when the name is not a plain spelling (`(expression)`, a call). */
function lastSegment(name: string, kind: string): string {
  const plain = name.replace(/<[^<>]*>|\[[^[\]]*\]/g, "");
  // An import names a path (`./cache.js`, `…/internal/bloblru`, `a::b`).
  const segment =
    kind === "imports"
      ? (plain
          .replace(/["'`]/g, "")
          .split(/::|\//)
          .filter(Boolean)
          .at(-1)
          ?.replace(/\.[^.]*$/, "") ?? "")
      : (plain.split(/::|\./).filter(Boolean).at(-1) ?? "");
  return /^[\p{L}\p{N}_$#-]+$/u.test(segment) ? segment : "";
}

/** Whether `link`, unresolved, could be a planned connection of
 * `plannedKind` (a code kind, or `general` for any) to `other`'s code. */
export function couldReach(
  link: OpenLink,
  plannedKind: string,
  other: RecordCode,
): boolean {
  if (plannedKind !== "general" && !shows[link.kind]?.includes(plannedKind))
    return false;
  if (!other.modules.has(link.module)) return false;
  if (
    link.hints.some((hint) =>
      typeof hint === "string"
        ? other.ids.has(hint)
        : other.keys.has(`${hint.file}\0${hint.key}`),
    )
  )
    return true;
  if (link.listed === "all") return false;
  const name = lastSegment(link.targetName, link.kind);
  // A name the source does not spell can be anything; where targets are
  // recorded, only if some are known to be left out.
  if (!name) return !link.hints.length || link.listed === "some";
  if (other.names.has(name)) return true;
  // An import names a module: a file or folder of the other code.
  return link.kind === "imports" && other.places.has(name);
}
