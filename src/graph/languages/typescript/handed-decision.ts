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
import { NAMED_BY_ENTRY, type Place } from "./handed-facts.js";
import { MOST_CALLERS } from "./handed-solve.js";

/** A symbol key's own name: `function:outer.inner~1` is `inner`. */
const identityIn = (key: string) =>
  key.slice(key.indexOf(":") + 1).replace(/~\d*$/, "");

/** How a settled link says it, in its data. */
interface Callers {
  /** The functions whose parameter the value is, by name. */
  of?: string[];
  /** Calls that hand the targets over: the first few. */
  from: Json[];
  /** There are more of these. */
  more?: true;
  /** Why it was open: the source of a package's entry names the targets. */
  entry?: string;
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
  if (callers.entry) rest.reason = callers.entry;
  for (const name of ["targets", "possibleLibraries"]) delete rest[name];
  return rest as Json;
}

/** What a call can reach, by the values handed over. */
export interface Targets {
  places: Place[];
  libraries: LibraryTarget[];
  /** The first calls that hand them over, one more than a link names. */
  from: string[];
  /** The keys of the functions whose parameter the value is. */
  of: string[];
  /** The value is what a package's entry source exports. */
  byEntry: boolean;
}
/** How many callers a link names. */
const NAMED = MOST_CALLERS - 1;
export function decision(
  one: Targets & { link: GraphLink; data: Json | undefined },
): LinkResolution {
  const { places, libraries, from, of, byEntry, link, data } = one;
  const { reason } = (data ?? {}) as { reason?: string };
  const targets = places.map(([file, key]) => ({ file, key }));
  const callers: Callers = {
    ...(of.length && { of: of.map(identityIn) }),
    from: from
      .slice(0, NAMED)
      .map((text) => placed(...(JSON.parse(text) as [string, string]))),
    ...(from.length > NAMED && { more: true as const }),
    ...(byEntry && reason && { entry: reason }),
  };
  return {
    linkId: link.id,
    targetId: null,
    data: {
      ...(data as object),
      ...(callers.entry && { reason: NAMED_BY_ENTRY }),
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
