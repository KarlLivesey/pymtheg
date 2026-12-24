// SPDX-License-Identifier: MIT
// What each value, parameter and result that calls rest on can be, over the
// stored facts of the files (handed-facts.ts). Each is a set that only grows.
// What is new in one is handed on, once, to the sets that rest on it: the
// work grows with the facts and not with how often a set is asked, and its
// end does not depend on the order the files come in.
import type { StoredFacts } from "../../types.js";
import { count } from "../../work.js";
import { NAMED } from "./handed-decision.js";
import {
  factKey,
  factsIn,
  type HandedFacts,
  type HandedMember,
  type KeyedFacts,
  type Place,
} from "./handed-facts.js";

/** The most kinds of value one place is followed for. */
const MOST_KINDS = 64;

/** A file's facts as the join reads them. */
interface Side extends HandedFacts {
  keyed: Record<string, KeyedFacts>;
  members: Map<string, HandedMember>[];
}
/** A kind of value: a type or a member's function, as one file describes it,
 * or a function of the checkout. */
export type Kind =
  | {
      file: string;
      type: number;
      /** The function that is this member of it. */
      method?: string;
      /** Known only to be of the type (`Value`'s "like"). */
      like?: true;
    }
  | { place: Place };
/** The calls that hand a kind over: the first few, and whether it is there
 * without one. */
interface From {
  calls: readonly string[];
  written: boolean;
}
const written: From = { calls: [], written: true };
/** What a place can hold. */
export interface Held {
  kinds: Map<string, { kind: Kind; from: From }>;
  /** What is not known of it, and where. */
  unknown: Set<string>;
  /** Too many kinds: nothing is taken from it. */
  beyond: boolean;
  /** It can be undefined. */
  absent: boolean;
}
export const least = (names: Iterable<string>) =>
  [...new Set(names)].sort().slice(0, NAMED);

export type Node =
  | { at: "value"; file: string; index: number }
  | { at: "parameter"; place: Place; index: number }
  | { at: "result"; place: Place };
export const nodeKey = (node: Node): string =>
  node.at === "value"
    ? `${node.index} ${node.file}`
    : `${node.at} ${node.at === "parameter" ? node.index : ""} ${factKey(node.place)}`;
/** A node while the join goes round. */
interface State {
  node: Node;
  held: Held;
  /** What rests on it. */
  flows: Flow[];
  /** What it holds that these have not been handed: kinds by key. */
  fresh: { kinds: Set<string>; unknown: string[] } | undefined;
}
/** Hands what a node holds to another. */
interface Flow {
  to: State;
  /** The calls that hand it over, where it is not handed over yet. */
  calls?: readonly string[];
  /** What is taken of each kind; undefined: the kind itself. */
  step?: (kind: Kind) => Step;
  /** What stands in for it where it is undefined. */
  instead?: Node;
  /** The results it already leads to, by key. */
  results?: Set<string>;
}

/** What files say of a declaration. */
export type Said = [file: string, facts: KeyedFacts][];
/** Where a file that is not read, or an import that is not followed, can use
 * a function, or an object that holds it, and why. */
export type UnreadUse = (
  place: Place,
  said: Said,
  /** What the object has the function under. */
  member?: string,
) => readonly [file: string, why: string] | undefined;
/** The facts of the files read so far, and what they settled. */
export interface Solved {
  stored: StoredFacts;
  sides: Map<string, Side | undefined>;
  /** The files that say something of a declaration, by key. */
  sayers: Map<string, readonly string[]>;
  done: Map<string, Held>;
}

export async function loadSides(
  join: Solved,
  paths: Iterable<string>,
): Promise<void> {
  const wanted = [...paths].filter((path) => !join.sides.has(path));
  if (!wanted.length) return;
  const data = await join.stored.dataOf(wanted);
  for (const path of wanted) {
    const { handed, keyed } = factsIn(data.get(path));
    join.sides.set(
      path,
      keyed && {
        ...handed,
        keyed,
        members: handed.types.map(({ members }) => new Map(members)),
      },
    );
  }
}
async function loadSayers(join: Solved, keys: Iterable<string>): Promise<void> {
  for (const key of keys)
    if (!join.sayers.has(key)) {
      const files = await join.stored.filesWith([key]);
      join.sayers.set(key, files);
      await loadSides(join, files);
    }
}

/** Works out what `roots` hold, with everything they rest on. */
export async function settle(
  join: Solved,
  roots: readonly Node[],
  unreadUse: UnreadUse,
): Promise<void> {
  const states = new Map<string, State>();
  /** Nodes with something to hand on. */
  const waiting: State[] = [];
  /** Nodes whose own facts have not been read. */
  let unopened: State[] = [];
  const sideOf = (file: string) => join.sides.get(file);

  const freshOf = (state: State) => {
    if (!state.fresh) {
      state.fresh = { kinds: new Set(), unknown: [] };
      waiting.push(state);
    }
    return state.fresh;
  };
  function addUnknown(state: State, why: string): void {
    if (state.held.unknown.has(why)) return;
    state.held.unknown.add(why);
    freshOf(state).unknown.push(why);
  }
  function goBeyond(state: State): void {
    if (state.held.beyond) return;
    state.held.beyond = true;
    state.held.kinds.clear();
    freshOf(state);
  }
  function addAbsent(state: State): void {
    if (state.held.absent) return;
    state.held.absent = true;
    freshOf(state);
  }
  function addKind(state: State, kind: Kind, from: From): void {
    const { held } = state;
    if (held.beyond) return;
    const key = kindKey(kind, sideOf);
    const known = held.kinds.get(key);
    if (known) {
      if (smaller(kind, known.kind)) known.kind = kind;
      const calls = least([...known.from.calls, ...from.calls]);
      if (
        (known.from.written || !from.written) &&
        calls.join() === known.from.calls.join()
      )
        return;
      known.from = { calls, written: known.from.written || from.written };
    } else {
      if (held.kinds.size === MOST_KINDS) return goBeyond(state);
      held.kinds.set(key, { kind, from });
    }
    freshOf(state).kinds.add(key);
  }
  /** Hands part of what a node holds, or all of it, to one that rests on it. */
  function hand(
    held: Held,
    flow: Flow,
    kinds: Iterable<string>,
    unknown: Iterable<string>,
  ): void {
    const { to, step, calls } = flow;
    for (const why of unknown) addUnknown(to, why);
    // A member, or what a call gives, can be undefined by itself.
    if (held.absent && !step)
      if (flow.instead) {
        const { instead } = flow;
        delete flow.instead;
        rest(to, instead);
      } else addAbsent(to);
    if (held.beyond) return goBeyond(to);
    for (const key of kinds) {
      count("resolve.typescript.handedOn");
      const { kind, from: before } = held.kinds.get(key)!;
      const from =
        calls && before.written
          ? { calls: least([...before.calls, ...calls]), written: false }
          : before;
      if (!step) {
        addKind(to, kind, from);
        continue;
      }
      const taken = step(kind);
      if (typeof taken === "string") addUnknown(to, taken);
      else if ("result" in taken) {
        const result: Node = { at: "result", place: taken.result };
        const name = nodeKey(result);
        flow.results ??= new Set();
        if (flow.results.has(name)) continue;
        flow.results.add(name);
        rest(to, result);
      } else {
        if (taken.unknown !== undefined) addUnknown(to, taken.unknown);
        for (const one of taken.kinds) addKind(to, one, from);
      }
    }
  }
  /** Makes a node rest on another. */
  function rest(to: State, on: Node, how: Omit<Flow, "to"> = {}): void {
    const flow: Flow = { to, ...how };
    const done = join.done.get(nodeKey(on));
    const state = done ? undefined : stateOf(on);
    state?.flows.push(flow);
    const held = done ?? state!.held;
    hand(held, flow, [...held.kinds.keys()], [...held.unknown]);
  }
  function stateOf(node: Node): State {
    const key = nodeKey(node);
    let state = states.get(key);
    if (!state) {
      const held = {
        kinds: new Map(),
        unknown: new Set<string>(),
        beyond: false,
        absent: false,
      };
      state = { node, held, flows: [], fresh: undefined };
      states.set(key, state);
      unopened.push(state);
    }
    return state;
  }

  /** Reads a node's own facts, once. False: they are not loaded yet. */
  function open(state: State, wanted: Wanted): boolean {
    const { node } = state;
    if (node.at === "value") return openValue(state, node, wanted);
    const said = saidOf(node.place, wanted);
    if (!said) return false;
    const { place } = node;
    const own = said.find(([file]) => file === place[0])?.[1].own;
    if (node.at === "parameter")
      return openParameter(state, node, own, said, wanted);
    if (!own)
      addUnknown(
        state,
        reasonAt("the result of a function that is not followed", ...place),
      );
    else if (!own.returns)
      addUnknown(
        state,
        reasonAt("a result whose type rests on the call", ...place),
      );
    for (const index of new Set(own?.returns))
      rest(state, { at: "value", file: place[0], index });
    return true;
  }
  function openValue(
    state: State,
    { file, index }: Node & { at: "value" },
    wanted: Wanted,
  ): boolean {
    if (!join.sides.has(file)) {
      wanted.files.add(file);
      return false;
    }
    const value = sideOf(file)?.values[index];
    if (!value) return true;
    const at = (index: number): Node => ({ at: "value", file, index });
    switch (value[0]) {
      case "type":
        addKind(state, { file, type: value[1] }, written);
        break;
      case "like":
        addKind(state, { file, type: value[1], like: true }, written);
        break;
      case "function":
        addKind(state, { place: [value[1], value[2]] }, written);
        break;
      case "absent":
        addAbsent(state);
        break;
      case "parameter":
        rest(state, {
          at: "parameter",
          place: [file, value[1]],
          index: value[2],
        });
        break;
      case "any of":
        for (const index of new Set(value[1])) rest(state, at(index));
        break;
      case "unknown":
        addUnknown(state, reasonAt(value[1], file));
        break;
      case "member":
      case "result": {
        const [, base] = value;
        addAbsent(state);
        rest(state, at(base), {
          step: (kind) => {
            const taken =
              value[0] === "member"
                ? memberOf(kind, value[2], sideOf)
                : resultOf(kind, value[2], sideOf);
            if (typeof taken === "string") return reasonAt(taken, file);
            return "kinds" in taken && taken.unknown !== undefined
              ? { ...taken, unknown: reasonAt(taken.unknown, file) }
              : taken;
          },
        });
      }
    }
    return true;
  }
  function openParameter(
    state: State,
    { place, index }: Node & { at: "parameter" },
    own: KeyedFacts["own"],
    said: Said,
    wanted: Wanted,
  ): boolean {
    // The function itself, and the objects it is kept in under a name.
    const uses: { place: Place; said: Said; member?: string }[] = [
      { place, said },
    ];
    let whole = true;
    for (const [, { uses: found }] of said)
      for (const { holder, member } of found ?? [])
        if (holder && member !== undefined) {
          const said = saidOf(holder, wanted);
          if (said) uses.push({ place: holder, said, member });
          else whole = false;
        }
    if (!whole) return false;
    const unknown = (why: string, file: string, symbol = "") =>
      addUnknown(state, reasonAt(why, file, symbol));

    if (!own) unknown("a function whose file could not be read", ...place);
    for (const { place, said, member } of uses) {
      const [writer, why] = unreadUse(place, said, member) ?? [];
      if (writer !== undefined) unknown(why!, writer);
    }
    /** The calls that hand over each value, which counts once. */
    const values = new Map<string, { node: Node; calls: Set<string> }>();
    let called = false;
    const fallback = own?.defaults[index] ?? undefined;
    const instead: Node | undefined =
      fallback === undefined
        ? undefined
        : { at: "value", file: place[0], index: fallback };
    for (const { said, member } of uses)
      for (const [file, { calls, uses }] of said) {
        for (const call of calls ?? []) {
          if (call.member !== member) continue;
          called = true;
          const given = call.args[index];
          if (given === -1)
            unknown("a value of a typed parameter", file, call.in);
          else if (given !== undefined) {
            const node: Node = { at: "value", file, index: given };
            const known = values.get(nodeKey(node));
            const from = JSON.stringify([file, call.in]);
            if (known) known.calls.add(from);
            else values.set(nodeKey(node), { node, calls: new Set([from]) });
          } else if (instead) rest(state, instead);
          else addAbsent(state);
        }
        for (const use of uses ?? [])
          if (use.holder && use.member !== undefined) continue;
          else if (use.member === undefined || use.member === member)
            unknown(use.how, file, use.in);
      }
    for (const { node, calls } of values.values())
      rest(state, node, {
        calls: least(calls),
        ...(instead && { instead }),
      });
    // One that is not exported is never called: it hands nothing on.
    if (!called && uses.some(({ said }) => said.some(([, { shows }]) => shows)))
      unknown("no call of it in the project", ...place);
    return true;
  }
  function saidOf(place: Place, wanted: Wanted): Said | undefined {
    const key = factKey(place);
    const files = join.sayers.get(key);
    if (!files) return void wanted.keys.add(key);
    return files.flatMap((file): Said => {
      const facts = sideOf(file)?.keyed[key];
      return facts ? [[file, facts]] : [];
    });
  }

  for (const root of roots) if (!join.done.has(nodeKey(root))) stateOf(root);
  while (unopened.length || waiting.length) {
    const closed: State[] = [];
    const wanted: Wanted = { files: new Set(), keys: new Set() };
    for (;;) {
      const state = unopened.pop();
      if (state) {
        if (!open(state, wanted)) closed.push(state);
        continue;
      }
      const next = waiting.pop();
      if (!next) break;
      const { kinds, unknown } = next.fresh!;
      next.fresh = undefined;
      for (const flow of next.flows)
        hand(next.held, flow, next.held.beyond ? [] : kinds, unknown);
    }
    await loadSides(join, wanted.files);
    await loadSayers(join, wanted.keys);
    unopened = closed;
  }
  for (const [key, { held }] of states) join.done.set(key, held);
}
/** What is to be loaded before a node's facts can be read. */
interface Wanted {
  files: Set<string>;
  keys: Set<string>;
}
/** What is taken of a kind: kinds, what a function of the checkout gives, or
 * why it is not known. */
type Step = { kinds: Kind[]; unknown?: string } | { result: Place } | string;
const reasonAt = (why: string, file: string, symbol = "") =>
  JSON.stringify([file, symbol, why]);

/** Of two files' descriptions of one kind, the first by path stands. */
const smaller = (a: Kind, b: Kind) =>
  !("file" in a) ||
  !("file" in b) ||
  a.file < b.file ||
  (a.file === b.file && a.type <= b.type);
function kindKey(
  kind: Kind,
  sideOf: (file: string) => Side | undefined,
): string {
  if ("place" in kind) return factKey(kind.place);
  const id = sideOf(kind.file)?.types[kind.type]?.id ?? "";
  return JSON.stringify([id, kind.method ?? "", kind.like ?? false]);
}
export const typeName = (id: string) =>
  id.slice(0, id.lastIndexOf(" ")) || "object";

/** What a member of a value holds, or why that is not known. */
function memberOf(
  kind: Kind,
  name: string,
  sideOf: (file: string) => Side | undefined,
): Step {
  if ("place" in kind || kind.method !== undefined)
    return "a member of a function";
  const side = sideOf(kind.file);
  const member = side?.members[kind.type]?.get(name);
  if (!member)
    return `${typeName(side?.types[kind.type]?.id ?? "")} has no member ${name}`;
  return member.gives
    ? { kinds: [{ ...kind, method: name }] }
    : typesOf(kind.file, member.holds ?? [-1]);
}
const typesOf = (file: string, types: readonly number[]): Step => ({
  kinds: types.flatMap((type) => (type < 0 ? [] : [{ file, type }])),
  ...(types.some((type) => type < 0) && {
    unknown: "a type that its caller's file does not describe",
  }),
});
/** What a call of a value gives, by the overloads its arguments fit. */
function resultOf(
  kind: Kind,
  given: number,
  sideOf: (file: string) => Side | undefined,
): Step {
  if ("place" in kind) return { result: kind.place };
  const side = sideOf(kind.file);
  const overloads = (
    kind.method === undefined
      ? side?.types[kind.type]
      : side?.members[kind.type]?.get(kind.method)
  )?.gives;
  if (!overloads) return "the result of a value that is no function here";
  if (!overloads.length) return typesOf(kind.file, [-1]);
  const fit = overloads.filter(
    ([least, most]) => given < 0 || (given >= least && given <= most),
  );
  return typesOf(kind.file, [
    ...new Set((fit.length ? fit : overloads).flatMap(([, , types]) => types)),
  ]);
}
