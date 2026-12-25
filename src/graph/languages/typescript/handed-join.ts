// SPDX-License-Identifier: MIT
// Says what calls that rest on a function's untyped parameters can reach: what
// its callers hand over, joined from the stored facts of their files
// (handed-facts.ts). These are the callers that the project shows. Other code
// can call the function too, so what is found is possible, never definite.
import type {
  GraphLink,
  LibraryTarget,
  LinkResolution,
  StoredFacts,
} from "../../types.js";
import { asAnalysed, decision, type Targets } from "./handed-decision.js";
import {
  factKey,
  OPEN_KEY,
  reaches,
  type Place,
  type Value,
} from "./handed-facts.js";
import { loadSides, nodeKey, settle, type Solved } from "./handed-solve.js";

/** Files whose open calls are settled together. */
const PAGE = 64;
/** The most files' facts, and settled sets, kept between pages. */
const KEPT_FILES = 512;
const KEPT_SETS = 50_000;
/** More targets than this by what code writes say too little of a call. */
const MOST_WRITTEN = 4;
export interface JoinInput {
  stored: StoredFacts;
  /** The files to settle, or every one with an open call. */
  files?: ReadonlySet<string>;
  /** A link by its file and its place in the file's links. */
  linkAt: (file: string, place: number) => GraphLink | undefined;
  /** Why a call is open where values can settle it. */
  reasons: ReadonlySet<string>;
}
/** The decisions of the calls that values handed over settle, by link id. */
export async function joinHanded(
  input: JoinInput,
): Promise<Map<string, LinkResolution>> {
  const { stored, linkAt, reasons } = input;
  const join: Solved = {
    stored,
    sides: new Map(),
    sayers: new Map(),
    done: new Map(),
  };
  const decisions = new Map<string, LinkResolution>();
  const open = (await stored.filesWith([OPEN_KEY])).filter(
    (file) => !input.files || input.files.has(file),
  );
  for (let start = 0; start < open.length; start += PAGE) {
    const page = open.slice(start, start + PAGE);
    if (join.sides.size > KEPT_FILES || join.done.size > KEPT_SETS) {
      join.sides.clear();
      join.sayers.clear();
      join.done.clear();
    }
    await loadSides(join, page);
    const asked = page.flatMap((file) =>
      (join.sides.get(file)?.open ?? []).flatMap(([place, index, member]) => {
        const link = linkAt(file, place);
        const data = link && asAnalysed(link.data);
        const { reason } = (data ?? {}) as { reason?: string };
        return link && reason !== undefined && reasons.has(reason)
          ? [{ file, index, member, link, data, reason }]
          : [];
      }),
    );
    await settle(
      join,
      asked.map(({ file, index }) => ({ at: "value", file, index })),
    );
    const settled = asked.flatMap((one) => {
      const targets = targetsOf(join, one);
      return targets ? [{ ...one, ...targets }] : [];
    });
    for (const one of settled) decisions.set(one.link.id, decision(one));
  }
  return decisions;
}

function targetsOf(
  join: Solved,
  {
    file,
    index,
    member,
  }: { file: string; index: number; member: string | null },
): Targets | undefined {
  const held = join.done.get(nodeKey({ at: "value", file, index }))!;
  const places = new Map<string, Place>();
  const libraries = new Map<string, LibraryTarget>();
  const from = new Set<string>();
  const of = parametersOf(join.sides.get(file)?.values ?? [], index);
  for (const { kind, from: callers } of held.kinds.values()) {
    if ("place" in kind) {
      if (member === null) places.set(factKey(kind.place), kind.place);
      if (member === null) for (const call of callers.calls) from.add(call);
      continue;
    }
    const name = member ?? kind.method;
    const side = join.sides.get(kind.file);
    const found =
      name === undefined || (member !== null && kind.method !== undefined)
        ? undefined
        : side?.members[kind.type]?.get(name);
    for (const place of found?.places ?? []) places.set(factKey(place), place);
    for (const [unit, symbol] of found?.library ?? []) {
      const target = { ...side!.units[unit]!, ...(symbol && { symbol }) };
      libraries.set(JSON.stringify(target), target);
    }
    // One that hands over what has no such member is not named.
    if (found?.places || found?.library)
      for (const call of callers.calls) from.add(call);
  }
  const found = places.size + libraries.size;
  if (!found) return undefined;
  if (
    found > MOST_WRITTEN &&
    reaches(
      join.sides.get(file)?.values ?? [],
      index,
      ([kind]) => kind === "written",
    )
  )
    return undefined;
  const inOrder = <T>(found: Map<string, T>) =>
    [...found].sort(([a], [b]) => (a < b ? -1 : 1)).map(([, item]) => item);
  return {
    places: inOrder(places),
    libraries: inOrder(libraries),
    from: [...from].sort(),
    of: [...of].sort(),
  };
}
/** The functions of a file whose parameter a value of it is, by key. */
function parametersOf(values: readonly Value[], index: number): Set<string> {
  const found = new Set<string>();
  reaches(values, index, (value) => {
    if (value[0] === "parameter") found.add(value[1]);
    return false;
  });
  return found;
}
