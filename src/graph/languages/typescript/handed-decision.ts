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
import type { Place } from "./handed-facts.js";

/** A symbol key's own name: `function:outer.inner~1` is `inner`. */
const identityIn = (key: string) =>
  key.slice(key.indexOf(":") + 1).replace(/~\d*$/, "");

/** How a settled link says it, in its data. */
interface Callers {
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

/** A link's data as its file was analysed, before a join changed it. */
export function asAnalysed(data: Json | undefined): Json | undefined {
  const { callers, ...rest } = (data ?? {}) as {
    callers?: Callers;
    [key: string]: unknown;
  };
  if (!callers) return data;
  for (const name of ["targets", "possibleLibraries"]) delete rest[name];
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
  one: Targets & { link: GraphLink; data: Json | undefined },
): LinkResolution {
  const { places, libraries, from, unknown, link, data } = one;
  const targets = places.map(([file, key]) => ({ file, key }));
  const callers: Callers = {
    from: from.map((text) => placed(...(JSON.parse(text) as [string, string]))),
    ...(unknown.length && {
      unknown: unknown
        .slice(0, NAMED)
        .map(([file, symbol, why]) => ({ ...placed(file, symbol), why })),
      ...(unknown.length > NAMED && { more: unknown.length - NAMED }),
    }),
  };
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
}
