// SPDX-License-Identifier: MIT
// What each value, parameter and result that calls rest on can be, over the
// stored facts of the files (handed-facts.ts). Each is a set that only grows.
// What is new in one is handed on, once, to the sets that rest on it: the
// work grows with the facts and not with how often a set is asked, and its
// end does not depend on the order the files come in. Who hands each over is
// worked out after that (`nameCallers`).
import type { StoredFacts } from "../../types.js";
import { count } from "../../work.js";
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
/** The most callers kept of each kind a place holds: those a link names
 * (handed-decision.ts), and one that says there are more. */
export const MOST_CALLERS = 9;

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
    }
  | { place: Place };
/** How a kind comes to be in a place. */
interface From {
  /** It is there without a call. */
  written: boolean;
  /** The first calls, in order, that hand it over; none until all is settled. */
  calls: string[];
  /** While the join goes round: the calls that hand it over at this place, and
   * the places it goes on to from here. */
  round?: { calls: Set<Iterable<string>>; to: Set<From> };
}
/** What a place can hold. */
export interface Held {
  kinds: Map<string, { kind: Kind; from: From }>;
  /** Too many kinds: nothing is taken from it. */
  beyond: boolean;
}
export type Node =
  | { at: "value"; file: string; index: number }
  | { at: "parameter"; place: Place; index: number }
  | { at: "result"; place: Place }
  | { at: "written"; place: Place; path: string };
export const nodeKey = (node: Node): string =>
  node.at === "value"
    ? `${node.index} ${node.file}`
    : `${node.at} ${node.at === "parameter" ? node.index : node.at === "written" ? node.path : ""} ${factKey(node.place)}`;
/** A node while the join goes round. */
interface State {
  node: Node;
  held: Held;
  /** What rests on it. */
  flows: Flow[];
  /** What it holds that these have not been handed: kinds by key. */
  fresh: Set<string> | undefined;
}
/** Hands what a node holds to another. */
interface Flow {
  to: State;
  /** The calls that hand it over, where it is not handed over yet. */
  calls?: ReadonlySet<string>;
  /** What is taken of each kind; undefined: the kind itself. */
  step?: (kind: Kind) => Step;
  /** The results it already leads to, by key. */
  results?: Set<string>;
}

/** What files say of a declaration. */
export type Said = [file: string, facts: KeyedFacts][];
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
): Promise<void> {
  const states = new Map<string, State>();
  /** Nodes with something to hand on, the first to have it first: one that
   * many hand to then hands on once, what all of them gave. */
  const waiting = new Set<State>();
  /** Nodes whose own facts have not been read. */
  let unopened: State[] = [];
  const sideOf = (file: string) => join.sides.get(file);

  const freshOf = (state: State) => {
    if (!state.fresh) {
      state.fresh = new Set();
      waiting.add(state);
    }
    return state.fresh;
  };
  function goBeyond(state: State): void {
    if (state.held.beyond) return;
    state.held.beyond = true;
    state.held.kinds.clear();
    freshOf(state);
  }
  function addKind(
    state: State,
    kind: Kind,
    written: boolean,
  ): From | undefined {
    const { held } = state;
    if (held.beyond) return undefined;
    const key = kindKey(kind, sideOf);
    const known = held.kinds.get(key);
    if (!known) {
      if (held.kinds.size === MOST_KINDS) return void goBeyond(state);
      const round = { calls: new Set<Iterable<string>>(), to: new Set<From>() };
      const from: From = { written, calls: [], round };
      held.kinds.set(key, { kind, from });
      freshOf(state).add(key);
      return from;
    }
    if (smaller(kind, known.kind)) known.kind = kind;
    if (written && !known.from.written) {
      known.from.written = true;
      freshOf(state).add(key);
    }
    return known.from;
  }
  /** Hands part of what a node holds, or all of it, to one that rests on it. */
  function hand(held: Held, flow: Flow, kinds: Iterable<string>): void {
    const { to, step, calls } = flow;
    if (held.beyond) return goBeyond(to);
    for (const key of kinds) {
      count("resolve.typescript.handedOn");
      const { kind, from } = held.kinds.get(key)!;
      const add = (one: Kind) => {
        const next = addKind(to, one, from.written && !calls);
        if (!next?.round) return;
        if (calls && from.written) next.round.calls.add(calls);
        // One settled before says itself who hands it over.
        if (from.round) from.round.to.add(next);
        else next.round.calls.add(from.calls);
      };
      if (!step) {
        add(kind);
        continue;
      }
      const taken = step(kind);
      if ("result" in taken) {
        const result: Node = { at: "result", place: taken.result };
        const name = nodeKey(result);
        flow.results ??= new Set();
        if (flow.results.has(name)) continue;
        flow.results.add(name);
        rest(to, result);
      } else for (const one of taken.kinds) add(one);
    }
  }
  /** Makes a node rest on another. */
  function rest(to: State, on: Node, how: Omit<Flow, "to"> = {}): void {
    const flow: Flow = { to, ...how };
    const done = join.done.get(nodeKey(on));
    const state = done ? undefined : stateOf(on);
    state?.flows.push(flow);
    const held = done ?? state!.held;
    hand(held, flow, [...held.kinds.keys()]);
  }
  function stateOf(node: Node): State {
    const key = nodeKey(node);
    let state = states.get(key);
    if (!state) {
      const held = { kinds: new Map(), beyond: false };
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
    if (node.at === "written") return openWritten(state, node, said);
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
        addKind(state, { file, type: value[1] }, true);
        break;
      case "function":
        addKind(state, { place: [value[1], value[2]] }, true);
        break;
      case "parameter":
        rest(state, {
          at: "parameter",
          place: [file, value[1]],
          index: value[2],
        });
        break;
      case "written":
        rest(state, {
          at: "written",
          place: [value[1], value[2]],
          path: value[3],
        });
        break;
      case "any of":
        for (const index of new Set(value[1])) rest(state, at(index));
        break;
      case "member":
      case "result": {
        const [, base] = value;
        rest(state, at(base), {
          step: (kind) =>
            value[0] === "member"
              ? memberOf(kind, value[2], sideOf)
              : resultOf(kind, value[2], sideOf),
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
    const places: { said: Said; member?: string }[] = [{ said }];
    let whole = true;
    for (const [, { kept }] of said)
      for (const [holder, member] of kept ?? []) {
        const said = saidOf(holder, wanted);
        if (said) places.push({ said, member });
        else whole = false;
      }
    if (!whole) return false;
    /** The calls that hand over each value, which counts once. */
    const values = new Map<string, { node: Node; calls: Set<string> }>();
    // What it is where no argument is given.
    const fallback = own?.defaults[index] ?? undefined;
    if (fallback !== undefined)
      rest(state, { at: "value", file: place[0], index: fallback });
    for (const { said, member } of places)
      for (const [file, { calls }] of said)
        for (const call of calls ?? []) {
          if (call.member !== member) continue;
          const given = call.args[index];
          // None is given, or one for a parameter with a type.
          if (given === undefined || given < 0) continue;
          const node: Node = { at: "value", file, index: given };
          const known = values.get(nodeKey(node));
          const from = JSON.stringify([file, call.in]);
          if (known) known.calls.add(from);
          else values.set(nodeKey(node), { node, calls: new Set([from]) });
        }
    for (const { node, calls } of values.values()) rest(state, node, { calls });
    return true;
  }
  /** What each file writes there; what writes it is named as a call is that
   * hands a value over. */
  function openWritten(
    state: State,
    { path }: Node & { at: "written" },
    said: Said,
  ): boolean {
    for (const [file, { writes }] of said)
      for (const write of writes ?? [])
        if (write.path === path)
          rest(
            state,
            { at: "value", file, index: write.value },
            { calls: new Set([JSON.stringify([file, write.in])]) },
          );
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
  while (unopened.length || waiting.size) {
    const closed: State[] = [];
    const wanted: Wanted = { files: new Set(), keys: new Set() };
    for (;;) {
      const state = unopened.pop();
      if (state) {
        if (!open(state, wanted)) closed.push(state);
        continue;
      }
      const [next] = waiting;
      if (!next) break;
      waiting.delete(next);
      const fresh = next.fresh!;
      next.fresh = undefined;
      for (const flow of next.flows)
        hand(next.held, flow, next.held.beyond ? [] : fresh);
    }
    await loadSides(join, wanted.files);
    await loadSayers(join, wanted.keys);
    unopened = closed;
  }
  nameCallers([...states.values()].map(({ held }) => held));
  for (const [key, { held }] of states) join.done.set(key, held);
}
/** Gives each kind the first calls that hand it over. Each call in order goes
 * as far as its value does, and stops where enough came before it: they also
 * came to every place behind. So no way is gone more than MOST_CALLERS times. */
function nameCallers(settled: readonly Held[]): void {
  const all = settled.flatMap(({ kinds }) =>
    [...kinds.values()].map(({ from }) => from),
  );
  const starts = new Map<string, From[]>();
  for (const from of all)
    for (const calls of from.round!.calls)
      for (const call of calls) {
        const list = starts.get(call);
        if (list) list.push(from);
        else starts.set(call, [from]);
      }
  for (const call of [...starts.keys()].sort()) {
    const next = starts.get(call)!;
    for (let from = next.pop(); from; from = next.pop()) {
      if (from.calls.length === MOST_CALLERS || from.calls.at(-1) === call)
        continue;
      count("resolve.typescript.handedOn");
      from.calls.push(call);
      for (const to of from.round!.to) next.push(to);
    }
  }
  for (const from of all) delete from.round;
}
/** What is to be loaded before a node's facts can be read. */
interface Wanted {
  files: Set<string>;
  keys: Set<string>;
}
/** What is taken of a kind: kinds, or what a function of the checkout gives. */
type Step = { kinds: Kind[] } | { result: Place };
const nothing: Step = { kinds: [] };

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
  return JSON.stringify([id, kind.method ?? ""]);
}
/** What a member of a value holds. */
function memberOf(
  kind: Kind,
  name: string,
  sideOf: (file: string) => Side | undefined,
): Step {
  if ("place" in kind || kind.method !== undefined) return nothing;
  const member = sideOf(kind.file)?.members[kind.type]?.get(name);
  if (!member) return nothing;
  return member.gives
    ? { kinds: [{ ...kind, method: name }] }
    : typesOf(kind.file, member.holds ?? []);
}
/** (-1: one that its caller's file does not describe.) */
const typesOf = (file: string, types: readonly number[]): Step => ({
  kinds: types.flatMap((type) => (type < 0 ? [] : [{ file, type }])),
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
  if (!overloads) return nothing;
  const fit = overloads.filter(
    ([least, most]) => given < 0 || (given >= least && given <= most),
  );
  return typesOf(kind.file, [
    ...new Set((fit.length ? fit : overloads).flatMap(([, , types]) => types)),
  ]);
}
