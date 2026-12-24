// SPDX-License-Identifier: MIT
// Settles calls that rest on a function's untyped parameters by what its
// callers hand over, joined from the stored facts of their files
// (handed-facts.ts). A parameter is what every call of its function in the
// project gives it: definite only if each use of the function is a call that
// was read and each value has the member. Anything else is said, never taken
// as absent, and leaves what is known as possible.
import type {
  GraphLink,
  LibraryTarget,
  LinkResolution,
  StoredFacts,
} from "../../types.js";
import {
  asAnalysed,
  decision,
  type Targets,
} from "./handed-decision.js";
import {
  factKey,
  OPEN_KEY,
  type Place,
} from "./handed-facts.js";
import {
  least,
  loadSides,
  nodeKey,
  settle,
  typeName,
  type Solved,
} from "./handed-solve.js";

/** Files whose open calls are settled together. */
const PAGE = 64;
/** The most files' facts, and settled sets, kept between pages. */
const KEPT_FILES = 512;
const KEPT_SETS = 50_000;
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
    const symbols = await stored.symbolsOf([
      ...new Set(settled.flatMap(({ places }) => places.map(([file]) => file))),
    ]);
    const idOf = ([file, key]: Place) =>
      symbols.get(file)?.find((symbol) => symbol.key === key)?.id;
    for (const one of settled) {
      const ids = one.places.flatMap((place) => idOf(place) ?? []);
      if (ids.length < one.places.length)
        one.unknown.push(["", "", "a target that is not in the graph"]);
      decisions.set(one.link.id, decision(one, ids));
    }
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
  const unknown = [...held.unknown]
    .sort()
    .map((text) => JSON.parse(text) as Targets["unknown"][number]);
  if (held.beyond)
    unknown.push([file, "", "more kinds of value than are followed"]);
  const places = new Map<string, Place>();
  const libraries = new Map<string, LibraryTarget>();
  const from: string[] = [];
  for (const { kind, from: callers } of held.kinds.values()) {
    from.push(...callers.calls);
    if ("place" in kind) {
      if (member === null) places.set(factKey(kind.place), kind.place);
      else unknown.push([file, "", "a member of a function"]);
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
    if (kind.like && found?.places)
      unknown.push([file, "", "a function known only by its type"]);
    if (!found?.places && !found?.library)
      unknown.push([
        file,
        "",
        name === undefined
          ? "a call of a value that is no function here"
          : `${typeName(side?.types[kind.type]?.id ?? "")} has no known member ${name}`,
      ]);
  }
  if (!places.size && !libraries.size) return undefined;
  const inOrder = <T>(found: Map<string, T>) =>
    [...found].sort(([a], [b]) => (a < b ? -1 : 1)).map(([, item]) => item);
  return {
    places: inOrder(places),
    libraries: inOrder(libraries),
    from: least(from),
    unknown,
  };
}
