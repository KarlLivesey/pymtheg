// SPDX-License-Identifier: MIT
// Settles calls that rest on a function's untyped parameters by what its
// callers hand over, joined from the stored facts of their files
// (handed-facts.ts). A parameter is what every call of its function in the
// project gives it: definite only if each use of the function is a call that
// was read and each value has the member. Anything else is said, never taken
// as absent, and leaves what is known as possible.
//
// Each parameter, result and value is a set that only grows while the join
// goes round, so its end does not depend on the order the files come in.
import { wordsOf } from "../../words.js";
import type {
  ContextFile,
  GraphLink,
  LibraryTarget,
  LinkResolution,
  StoredFacts,
} from "../../types.js";
import {
  asAnalysed,
  decision,
  NAMED,
  nameIn,
  type Targets,
} from "./handed-decision.js";
import {
  factKey,
  factsIn,
  OPEN_KEY,
  UNREAD_KEY,
  type HandedFacts,
  type HandedMember,
  type KeyedFacts,
  type Place,
} from "./handed-facts.js";

/** Files whose open calls are settled together. */
const PAGE = 64;
/** The most files' facts, and settled sets, kept between pages. */
const KEPT_FILES = 512;
const KEPT_SETS = 50_000;
/** The most kinds of value one place is followed for. */
const MOST_KINDS = 64;

/** A file's facts as the join reads them. */
interface Side extends HandedFacts {
  keyed: Record<string, KeyedFacts>;
  members: Map<string, HandedMember>[];
}
/** A kind of value: a type or a member's function, as one file describes it,
 * or a function of the checkout. */
type Kind =
  | {
      file: string;
      type: number;
      /** The function that is this member of it. */
      method?: string;
      /** Known only to be of the type (`Value`'s "like"). */
      like?: true;
    }
  | { place: Place };
/** What a place can hold. `from`: the calls that hand it over. */
interface Held {
  kinds: Map<string, { kind: Kind; from: readonly string[] }>;
  /** What is not known of it, and where. */
  unknown: Set<string>;
  /** Too many kinds: nothing is taken from it. */
  beyond: boolean;
}
const nothing = (): Held => ({
  kinds: new Map(),
  unknown: new Set(),
  beyond: false,
});
const least = (names: Iterable<string>) =>
  [...new Set(names)].sort().slice(0, NAMED);

type Node =
  | { at: "value"; file: string; index: number }
  | { at: "parameter"; place: Place; index: number }
  | { at: "result"; place: Place };
const nodeKey = (node: Node): string =>
  node.at === "value"
    ? `${node.index} ${node.file}`
    : `${node.at} ${node.at === "parameter" ? node.index : ""} ${factKey(node.place)}`;
/** A node of the join while it goes round. */
interface State {
  node: Node;
  held: Held;
  /** The nodes that rest on it. */
  users: Set<State>;
  waiting: boolean;
}

/** What files that are not read write, or could not be read: a name, with
 * the first of them and why it counts. */
type Unread = ReadonlyMap<string, readonly [file: string, why: string]>;
/** For the name of any function. */
const ANY = "*";
/** The join over one store, with what it keeps between pages. */
interface Join {
  stored: StoredFacts;
  sides: Map<string, Side | undefined>;
  /** The files that say something of a declaration, by key. */
  sayers: Map<string, readonly string[]>;
  done: Map<string, Held>;
  /** Files that are not read, with their words. */
  components: readonly ContextFile[];
  unread: Unread | undefined;
}

async function loadSides(join: Join, paths: Iterable<string>): Promise<void> {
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
async function loadSayers(join: Join, keys: Iterable<string>): Promise<void> {
  for (const key of keys)
    if (!join.sayers.has(key)) {
      const files = await join.stored.filesWith([key]);
      join.sayers.set(key, files);
      await loadSides(join, files);
    }
}
/** Every name such a file writes: it may use a function of that name. */
async function unreadNames(join: Join): Promise<Unread> {
  if (join.unread) return join.unread;
  const names = new Map<string, readonly [string, string]>();
  const add = (words: readonly string[], path: string, why: string) => {
    for (const name of words)
      if (!names.has(name)) names.set(name, [path, why]);
  };
  const failed = "a file that could not be read writes its name";
  for (const { path, text } of await join.stored.failed())
    add(wordsOf(text), path, failed);
  for (const { path, text, status } of join.components)
    if (status === "failed") add([ANY], path, "a file that is not read");
    else add(text.split(" "), path, "a file that is not read writes its name");
  const files = await join.stored.filesWith([UNREAD_KEY]);
  await loadSides(join, files);
  for (const path of files)
    add(join.sides.get(path)?.keyed[UNREAD_KEY]?.names ?? [], path, failed);
  return (join.unread = names);
}
/** Where such a file may use a function: it writes a name of it. */
function unreadUse(
  unread: Unread,
  [file, symbol]: Place,
  aliases: readonly string[],
): readonly [file: string, why: string] | undefined {
  for (const name of [ANY, nameIn(symbol), ...aliases])
    if (name !== "default" && unread.has(name)) return unread.get(name);
  if (!aliases.includes("default")) return undefined;
  // An import gives it any name, and names the file, or for `index` its folder.
  const [name = "", folder = ""] = file.split("/").reverse();
  const stem = name.replace(/\..*$/, "");
  const words = wordsOf(stem === "index" ? folder : stem);
  return words.every((word) => unread.has(word))
    ? (unread.get(words[0] ?? "") ?? [...unread.values()][0])
    : undefined;
}

/** What `roots` hold, with everything they rest on. */
async function settle(join: Join, roots: readonly Node[]): Promise<void> {
  const unread = await unreadNames(join);
  const states = new Map<string, State>();
  /** The nodes to work out, the one asked for last first: the others rest on
   * it. A node comes again only when something it rests on has grown. */
  const waiting: State[] = [];
  /** Those that need a file, or files, that are not loaded. */
  let sides = new Set<string>();
  let sayers = new Set<string>();
  let short = new Set<State>();
  const wait = (state: State) => {
    if (state.waiting) return;
    state.waiting = true;
    waiting.push(state);
  };
  const ask = (node: Node, user?: State): Held => {
    const key = nodeKey(node);
    const known = join.done.get(key);
    if (known) return known;
    let state = states.get(key);
    if (!state) {
      state = { node, held: nothing(), users: new Set(), waiting: false };
      states.set(key, state);
      wait(state);
    }
    if (user) state.users.add(user);
    return state.held;
  };
  for (const root of roots) ask(root);
  for (;;) {
    for (let state = waiting.pop(); state; state = waiting.pop()) {
      state.waiting = false;
      const here = state;
      const next = computed(here.node, {
        ask: (node) => ask(node, here),
        sideOf: (file) => {
          if (!join.sides.has(file)) {
            sides.add(file);
            short.add(here);
          }
          return join.sides.get(file);
        },
        sayersOf: (place) => {
          const key = factKey(place);
          const files = join.sayers.get(key);
          if (!files) {
            sayers.add(key);
            short.add(here);
          }
          return files;
        },
        unread,
      });
      if (same(here.held, next)) continue;
      here.held = next;
      for (const user of here.users) wait(user);
    }
    if (!short.size) break;
    const again = short;
    const [files, keys] = [sides, sayers];
    [sides, sayers, short] = [new Set(), new Set(), new Set()];
    await loadSides(join, files);
    await loadSayers(join, keys);
    for (const state of again) wait(state);
  }
  for (const [key, { held }] of states) join.done.set(key, held);
}
const same = (a: Held, b: Held) =>
  a.beyond === b.beyond &&
  a.kinds.size === b.kinds.size &&
  a.unknown.size === b.unknown.size &&
  [...b.kinds].every(
    ([key, { from }]) => a.kinds.get(key)?.from.join() === from.join(),
  );

/** What one node reads of the join. */
interface Reads {
  ask: (node: Node) => Held;
  sideOf: (file: string) => Side | undefined;
  /** Undefined until they are loaded, with their facts. */
  sayersOf: (place: Place) => readonly string[] | undefined;
  unread: Unread;
}
/** What a node holds as far as it is known now: never more than it will. While
 * facts are missing it says nothing of that, as a ring would keep it. */
function computed(node: Node, { ask, sideOf, sayersOf, unread }: Reads): Held {
  const found = nothing();
  const unknown = (why: string, file: string, symbol = "") =>
    void found.unknown.add(JSON.stringify([file, symbol, why]));
  const addKind = (kind: Kind, from: readonly string[]) => {
    const key = kindKey(kind, sideOf);
    const known = found.kinds.get(key);
    found.kinds.set(key, {
      kind: known && smaller(known.kind, kind) ? known.kind : kind,
      from: known ? least([...known.from, ...from]) : from,
    });
  };
  const take = (held: Held, from?: string) => {
    if (held.beyond) found.beyond = true;
    for (const why of held.unknown) found.unknown.add(why);
    for (const { kind, from: before } of held.kinds.values())
      addKind(kind, before.length || !from ? before : [from]);
  };
  if (node.at === "value") {
    const { file } = node;
    const side = sideOf(file);
    const value = side?.values[node.index];
    if (!side || !value) return found;
    const at = (index: number) => ask({ at: "value", file, index });
    switch (value[0]) {
      case "type":
        addKind({ file, type: value[1] }, []);
        break;
      case "like":
        addKind({ file, type: value[1], like: true }, []);
        break;
      case "function":
        addKind({ place: [value[1], value[2]] }, []);
        break;
      case "parameter":
        take(
          ask({ at: "parameter", place: [file, value[1]], index: value[2] }),
        );
        break;
      case "any of":
        for (const index of value[1]) take(at(index));
        break;
      case "unknown":
        unknown(value[1], file);
        break;
      case "member":
      case "result": {
        const base = at(value[1]);
        if (base.beyond) found.beyond = true;
        for (const why of base.unknown) found.unknown.add(why);
        for (const { kind, from } of base.kinds.values()) {
          const step =
            value[0] === "member"
              ? memberOf(kind, value[2], sideOf)
              : resultOf(kind, value[2], sideOf);
          if (typeof step === "string") unknown(step, file);
          else if ("place" in step)
            take(ask({ at: "result", place: step.place }));
          else if ("kind" in step) addKind(step.kind, from);
          else {
            for (const type of step.types)
              if (type < 0)
                unknown(
                  "a type that its caller's file does not describe",
                  file,
                );
              else addKind({ file: step.file, type }, from);
          }
        }
        break;
      }
    }
  } else {
    const { place } = node;
    const saidOf = (place: Place) =>
      sayersOf(place)?.flatMap((file): [string, KeyedFacts][] => {
        const facts = sideOf(file)?.keyed[factKey(place)];
        return facts ? [[file, facts]] : [];
      });
    const said = saidOf(place);
    if (!said) return found;
    const own = said.find(([file]) => file === place[0])?.[1].own;
    if (node.at === "result") {
      if (!own)
        unknown("the result of a function that is not followed", ...place);
      for (const index of own?.returns ?? [])
        take(ask({ at: "value", file: place[0], index }));
    } else {
      if (!own) unknown("a function whose file could not be read", ...place);
      const aliases = said.flatMap(([, { aliases = [], uses = [] }]) => [
        ...aliases,
        // Called by the name an object keeps it under.
        ...uses.flatMap(({ holder, member }) =>
          holder && member !== undefined ? [member] : [],
        ),
      ]);
      const [writer, why] = unreadUse(unread, place, aliases) ?? [];
      if (writer !== undefined) unknown(why!, writer);
      let called = false;
      let missing = false;
      const fallback = own?.defaults[node.index];
      /** The calls and uses of the function, or of a member that is it. */
      const usedBy = (
        said: readonly (readonly [string, KeyedFacts])[] | undefined,
        member?: string,
      ) => {
        if (!said) return void (missing = true);
        for (const [file, { calls, uses }] of said) {
          for (const call of calls ?? []) {
            if (call.member !== member) continue;
            called = true;
            const given = call.args[node.index];
            if (given === -1)
              unknown("a value of a typed parameter", file, call.in);
            else if (given !== undefined)
              take(
                ask({ at: "value", file, index: given }),
                JSON.stringify([file, call.in]),
              );
            else if (fallback !== undefined && fallback !== null)
              take(ask({ at: "value", file: place[0], index: fallback }));
          }
          for (const use of uses ?? [])
            if (use.holder && use.member !== undefined)
              usedBy(saidOf(use.holder), use.member);
            else if (use.member === undefined || use.member === member)
              unknown(use.how, file, use.in);
        }
      };
      usedBy(said);
      // One that is not exported is never called: it hands nothing on.
      if (own?.exported && !called && !missing)
        unknown("no call of it in the project", ...place);
    }
  }
  if (found.beyond || found.kinds.size > MOST_KINDS) {
    found.beyond = true;
    found.kinds.clear();
  }
  return found;
}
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
const typeName = (id: string) => id.slice(0, id.lastIndexOf(" ")) || "object";

/** What a member of a value holds, or why that is not known. */
function memberOf(
  kind: Kind,
  name: string,
  sideOf: (file: string) => Side | undefined,
): { kind: Kind } | { file: string; types: number[] } | string {
  if ("place" in kind || kind.method !== undefined)
    return "a member of a function";
  const side = sideOf(kind.file);
  const member = side?.members[kind.type]?.get(name);
  if (!member)
    return `${typeName(side?.types[kind.type]?.id ?? "")} has no member ${name}`;
  return member.gives
    ? { kind: { ...kind, method: name } }
    : { file: kind.file, types: member.holds ?? [-1] };
}
/** What a call of a value gives, by the overloads its arguments fit. */
function resultOf(
  kind: Kind,
  given: number,
  sideOf: (file: string) => Side | undefined,
): { place: Place } | { file: string; types: number[] } | string {
  if ("place" in kind) return { place: kind.place };
  const side = sideOf(kind.file);
  const overloads = (
    kind.method === undefined
      ? side?.types[kind.type]
      : side?.members[kind.type]?.get(kind.method)
  )?.gives;
  if (!overloads) return "the result of a value that is no function here";
  if (!overloads.length) return { file: kind.file, types: [-1] };
  const fit = overloads.filter(
    ([least, most]) => given < 0 || (given >= least && given <= most),
  );
  return {
    file: kind.file,
    types: [
      ...new Set(
        (fit.length ? fit : overloads).flatMap(([, , types]) => types),
      ),
    ],
  };
}
export interface JoinInput {
  stored: StoredFacts;
  /** Files that can call these functions and are not read, as context. */
  components: readonly ContextFile[];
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
  const join: Join = {
    stored,
    sides: new Map(),
    sayers: new Map(),
    done: new Map(),
    components: input.components,
    unread: undefined,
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
  join: Join,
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
    from.push(...callers);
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
