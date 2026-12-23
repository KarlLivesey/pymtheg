// SPDX-License-Identifier: MIT
// Decisions that a module made before its files are written (`DecidedFiles`):
// each file of a first index is then written once, with its links and what
// they point to. A row's number is its file's number and the place in the
// list that the file is written from, so only this store counts places.
import { addedLinkId, compare, libraryTarget } from "../identity.js";
import type {
  AddedLink,
  DecidedFiles,
  GraphLibrary,
  GraphSymbol,
  LibraryTarget,
  LinkDecision,
} from "../types.js";
import type { AddedRow, Decision, Targets } from "./decisions.js";
import { symbolKey } from "./keys.js";
import { fileNumber, type NumberedStore } from "./store.js";

/** One file's symbols and decisions until it is written. */
export interface DecidedFile {
  symbols: readonly GraphSymbol[];
  links: readonly (Targets | undefined)[];
  added: readonly AddedRow[];
}
export interface Decided {
  files: Map<string, DecidedFile>;
  /** The row of each symbol of these files, by public id. */
  rows: Map<string, number>;
  /** What the rows of links with the same targets hold. */
  known: Map<Targets, Decision>;
}

/** Whether every file has its number, so that what points to it can be
 * written before it is. */
export function takeDecided(
  store: NumberedStore,
  module: string,
  { decided, symbols, links }: DecidedFiles,
  versionSource: (path: string) => boolean,
): boolean {
  const rows = new Map<string, number>();
  for (const [path, listed] of symbols) {
    const file = fileNumber(store, path);
    if (file === undefined) return false;
    for (const [place, { id }] of listed.entries())
      rows.set(id, symbolKey(file, place));
  }
  const targets = sharedTargets(versionSource);
  const added = new Map<string, AddedRow[]>();
  for (const {
    file,
    key,
    sourceId,
    kind,
    targetName,
    range,
    data,
    ...to
  } of links) {
    const row: AddedRow = {
      sourceId,
      kind,
      targetName,
      range,
      ...(data === undefined ? {} : { data }),
      ...(targets(to) ?? OPEN),
      id: addedLinkId(store.projectId, module, file, key),
    };
    const beside = added.get(file);
    if (beside) beside.push(row);
    else added.set(file, [row]);
  }
  const files = new Map<string, DecidedFile>();
  for (const [path, listed] of symbols)
    files.set(path, {
      symbols: listed,
      links: (decided.get(path) ?? []).map((decision) => targets(decision)),
      added: (added.get(path) ?? []).sort((a, b) => compare(a.id, b.id)),
    });
  store.decided = { files, rows, known: new Map() };
  return true;
}
const OPEN: Targets = {
  targetId: null,
  candidates: [],
  resolution: "unresolved",
};

/** What a decision or an added link points to. */
type PointsTo =
  | LinkDecision
  | Pick<AddedLink, "targetId" | "candidateIds" | "library" | "libraries">;
interface Library {
  libraries: GraphLibrary[];
}
/** Links to the same symbol or library share one object. */
function sharedTargets(versionSource: (path: string) => boolean) {
  const symbols = new Map<string, Targets>();
  const libraries = new Map<string, Targets & Library>();
  const known = <T>(all: Map<string, T>, key: string, make: () => T): T => {
    let one = all.get(key);
    if (!one) all.set(key, (one = make()));
    return one;
  };
  const library = (target: LibraryTarget): Targets & Library => {
    const { ecosystem, unit, symbol, version, versionSource: from } = target;
    const key = [ecosystem, unit, symbol, version, from, target.evidence];
    return known(libraries, key.join("\u0000"), () => ({
      targetId: null,
      candidates: [],
      libraries: [libraryTarget(target, true, versionSource)],
      resolution: "library",
    }));
  };
  return (decision: PointsTo | undefined): Targets | undefined => {
    if (decision?.library) return library(decision.library);
    if (decision?.candidateIds)
      return {
        targetId: null,
        candidates: decision.candidateIds.map((id) => ({
          id,
          status: "clean",
        })),
        libraries:
          decision.libraries?.flatMap((one) => library(one).libraries) ?? [],
        resolution: "resolved",
      };
    const targetId = decision?.targetId;
    return targetId
      ? known(symbols, targetId, () => ({
          targetId,
          candidates: [],
          resolution: "resolved",
        }))
      : undefined;
  };
}
