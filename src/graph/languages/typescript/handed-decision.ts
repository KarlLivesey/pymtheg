// SPDX-License-Identifier: MIT
// What a link says that values handed over settle (handed-join.ts), and what
// it said before: a decision is taken back when callers go, so nothing the
// analysis wrote is lost.
import type {
  GraphLink,
  Json,
  LibraryTarget,
  LinkResolution,
} from "../../types.js";
import { unreadCallersAssumption, type Place } from "./handed-facts.js";

/** A symbol key's own name: `function:outer.inner~1` is `inner`. */
const identityIn = (key: string) =>
  key.slice(key.indexOf(":") + 1).replace(/~\d*$/, "");
export const nameIn = (key: string) => identityIn(key).split(".").at(-1)!;

/** How a settled link says it, in its data. */
interface Callers {
  /** Why the call was open. */
  open: string;
  /** The calls that hand the values over. */
  from: Json[];
  /** What is not known, and where: the targets are possible then. */
  unknown?: Json[];
  /** How many more of these there are. */
  more?: number;
}
const placed = (file: string, symbol: string): { [key: string]: Json } => ({
  file,
  ...(symbol.includes(":") && { symbol: identityIn(symbol) }),
});

const assumedBefore = (assumes: readonly string[]): [string, Json][] => {
  const before = assumes.filter((one) => one !== unreadCallersAssumption);
  return before.length ? [["assumes", before]] : [];
};
/** A link's data as its file was analysed, before a join changed it. */
export function asAnalysed(data: Json | undefined): Json | undefined {
  const { callers, ...rest } = (data ?? {}) as {
    callers?: Callers;
    [key: string]: unknown;
  };
  if (!callers) return data;
  if ("reason" in rest)
    for (const name of ["targets", "possibleLibraries"]) delete rest[name];
  else {
    // `callers` stands where the reason stood.
    return Object.fromEntries(
      Object.entries(data as { [key: string]: Json }).flatMap(
        ([name, value]) =>
          name === "callers"
            ? [["reason", callers.open]]
            : name === "targets" || name === "libraryFacts"
              ? []
              : name === "assumes"
                ? assumedBefore(value as string[])
                : [[name, value]],
      ),
    );
  }
  return rest as Json;
}

/** What a call can reach, by the values handed over. */
export interface Targets {
  places: Place[];
  libraries: LibraryTarget[];
  from: string[];
  unknown: [file: string, symbol: string, why: string][];
}
/** How many callers, and reasons, a link names. */
export const NAMED = 8;
export function decision(
  one: Targets & { link: GraphLink; data: Json | undefined; reason: string },
  ids: string[],
): LinkResolution {
  const { places, libraries, from, unknown, link, data, reason } = one;
  const targets = places.map(([file, key]) => ({ file, key }));
  const callers: Callers = {
    open: reason,
    from: from.map((text) => placed(...(JSON.parse(text) as [string, string]))),
    ...(unknown.length && {
      unknown: unknown
        .slice(0, NAMED)
        .map(([file, symbol, why]) => ({ ...placed(file, symbol), why })),
      ...(unknown.length > NAMED && { more: unknown.length - NAMED }),
    }),
  };
  if (unknown.length)
    return {
      linkId: link.id,
      targetId: null,
      data: {
        ...(data as object),
        callers,
        ...(targets.length && { targets }),
        ...(libraries.length && {
          possibleLibraries: libraries.map((library) => {
            const { evidence: _evidence, ...rest } = library;
            void _evidence;
            return { ...rest, reason: "callers-not-all-known" };
          }),
        }),
      } as unknown as Json,
    };
  const { assumes = [] } = data as { assumes?: string[] };
  const settled = {
    ...Object.fromEntries(
      Object.entries(data as object).map(([name, value]) =>
        name === "reason" ? ["callers", callers] : [name, value],
      ),
    ),
    assumes: [...assumes, unreadCallersAssumption].sort(),
    ...(targets.length && { targets }),
    ...(libraries.length && { libraryFacts: libraries }),
  } as unknown as Json;
  const linkId = link.id;
  if (ids.length + libraries.length > 1)
    return {
      linkId,
      data: settled,
      candidateIds: ids,
      ...(libraries.length && { libraries }),
    };
  return libraries.length
    ? { linkId, data: settled, library: libraries[0]! }
    : { linkId, data: settled, targetId: ids[0]! };
}
