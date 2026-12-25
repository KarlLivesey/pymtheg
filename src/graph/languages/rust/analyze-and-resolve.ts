// SPDX-License-Identifier: MIT
/**
 * The analysis and the resolution of one set of links from one run of the
 * resolver: its targets and derived links, and, for the links' stored data,
 * why the others stay open. A kept setup can stand for the run's own.
 */
import type {
  AddedLink,
  GraphLink,
  GraphSymbol,
  Json,
  LinkResolution,
} from "../../types.js";
import { linkCheckProgress } from "../../work.js";
import { linkOrder } from "./order.js";
import { addToGroup } from "../../../shared/groups.js";
import { keyed } from "./resolve-common.js";
import {
  decideLink,
  decideLoop,
  finishDecisions,
  startDecisions,
} from "./resolve-decide.js";
import { macroBodyCalls } from "./resolve-macro-bodies.js";
import { implReceivers } from "./resolve-members.js";
import { goBack } from "./resolve-retry.js";
import { RustResolver } from "./resolve-state.js";
import {
  finishResolutions,
  setUpResolver,
  type resolveRust,
} from "./resolve.js";
import { markLinkConditions } from "./resolve-layout.js";
import { markSymbolPresence } from "./resolve-scope-effects.js";
import {
  libraryTraitImplMethods,
  symbolsById,
  traitImplMethods,
} from "./resolve-trait-objects.js";

/**
 * Resolves with the analysis pass's arguments: its callbacks are called, and
 * the resolutions and derived links returned. For a scope (C-36), `outside`
 * holds each other file's link with its data as stored, which the derived
 * links and the retries read.
 */
export function analyzeAndResolve(
  args: Parameters<typeof resolveRust>,
  outside?: ReadonlyMap<GraphLink, Json | undefined>,
  /**
   * The kept process's setup (index-phases.ts): `reuse` stands for this
   * run's setup, `keep` receives the setup this run made, and `check`
   * compares a reused setup with a fresh one (the test suite's and the
   * fuzzer's guard).
   */
  setup?: Setup,
): Resolved {
  // The setup this run used or made: once the run ends, what it added to
  // the setup's containers is let go, so the setup holds only what it held
  // when it was made (setupBytes); each use fills them again from its copies.
  let used = setup?.reuse;
  try {
    return run(
      args,
      outside,
      setup && {
        ...setup,
        ...(setup.keep
          ? {
              keep: (snapshot: SetupSnapshot) => {
                used = snapshot;
                setup.keep!(snapshot);
              },
            }
          : {}),
      },
    );
  } finally {
    if (used) releaseSetup(used);
  }
}

type Setup = {
  reuse?: SetupSnapshot;
  keep?: (snapshot: SetupSnapshot) => void;
  check?: (st: RustResolver) => void;
};
export type Resolved = { resolutions: LinkResolution[]; derived: AddedLink[] };

function run(
  args: Parameters<typeof resolveRust>,
  outside: ReadonlyMap<GraphLink, Json | undefined> | undefined,
  setup: Setup | undefined,
): Resolved {
  const [, uncertain, , markConditions, given, libraryAudit, , , scopeAudit] =
    args;
  if (!uncertain || given || libraryAudit || scopeAudit)
    throw Error("analyzeAndResolve takes the analysis pass's arguments");
  // The conditions setup gives each link, which its stored data will hold.
  const gates = new Map<GraphLink, string[]>();
  const derived: AddedLink[] = [];
  args = [...args] as Parameters<typeof resolveRust>;
  args[3] = (link, conditions) => {
    gates.set(link, conditions);
    markConditions?.(link, conditions);
  };
  args[4] = (link) => derived.push(link);
  const st = new RustResolver(...args);
  if (setup?.reuse) {
    restoreSetup(st, setup.reuse);
    // What setup reports to the analysis is this run's.
    markLinkConditions(st);
    markSymbolPresence(st);
    setup.check?.(st);
  } else {
    setUpResolver(st);
    setup?.keep?.(saveSetup(st));
  }
  // What follows a file's decisions, and the links derived in the end, read
  // each link as the store will hold it: a call in a macro body takes its
  // conditions from its invocation's.
  const gated = (links: Iterable<[GraphLink, string[]]>) =>
    [...links].map(([link, conditions]): [GraphLink, Json] => [
      link,
      // Assigned over the existing key, as the analysis writes it.
      { ...(link.data as Record<string, Json>), conditions },
    ]);
  const byFile = new Map<string, [GraphLink, string[]][]>();
  for (const each of gates) addToGroup(byFile, each[0].file, each);
  decideLoop(st, (file) =>
    withData(gated(byFile.get(file) ?? []), () => goBack(st)),
  );
  return withData([...gated(gates), ...(outside ?? [])], () => {
    finishDecisions(st);
    // A copy: a kept setup's containers are emptied after the run.
    return { resolutions: [...finishResolutions(st)], derived };
  });
}

/** A file at its turn: its symbols, the links other files read, and its own. */
export interface Turn {
  symbols: readonly GraphSymbol[];
  shared: readonly GraphLink[];
  own: readonly GraphLink[];
  /** Takes what was decided for it; its own links are of no more use. */
  done: (decisions: Resolved) => void;
}

/**
 * The decisions `analyzeAndResolve` makes of a whole project, file by file:
 * the arguments hold only the links other files read, and `turns` brings each
 * file's own as it is decided. What is derived of a file asks only its own
 * links and what the setup knows, so it is made at its turn too.
 */
export function resolveByTurn(
  args: Parameters<typeof resolveRust>,
  turns: Iterable<Turn>,
  links: number,
): void {
  const gates = new Map<GraphLink, string[]>();
  const [, , , markConditions] = args;
  args = [...args] as Parameters<typeof resolveRust>;
  args[3] = (link, conditions) => {
    gates.set(link, conditions);
    markConditions?.(link, conditions);
  };
  let derived: AddedLink[] = [];
  const derive = (link: AddedLink) => derived.push(link);
  args[4] = derive;
  const st = new RustResolver(...args);
  setUpResolver(st);
  startDecisions(st);
  const byId = symbolsById(st);
  const report = linkCheckProgress(links, st.ctx.linkProgress);
  let checked = 0;
  for (const { symbols, shared, own, done } of turns) {
    markLinkConditions(st, own);
    const all = linkOrder([...shared, ...own]);
    for (const link of all) {
      report?.(checked++);
      decideLink(st, link);
    }
    const gated = all.flatMap((link): [GraphLink, Json][] => {
      const conditions = gates.get(link);
      gates.delete(link);
      return conditions
        ? [[link, { ...(link.data as Record<string, Json>), conditions }]]
        : [];
    });
    withData(gated, () => {
      goBack(st);
      const emit = keyed(derive);
      macroBodyCalls(st, emit, all);
      traitImplMethods(st, emit, all, byId);
      implReceivers(
        st,
        emit,
        symbols.filter(({ id }) => byId.has(id)),
      );
      libraryTraitImplMethods(st, st.resolutions, derive, all, byId);
    });
    done({ resolutions: st.resolutions.splice(0), derived });
    derived = [];
    st.retriedImpls.clear();
  }
  report?.(checked);
  // Only the counts are left to finish.
  finishResolutions(st);
}

/**
 * `work` with these links' data in place of their own, which is put back
 * whatever fails: the links are the caller's (the kept process reuses them).
 */
function withData<T>(
  links: readonly (readonly [GraphLink, Json | undefined])[],
  work: () => T,
): T {
  const own = new Map<GraphLink, Json | undefined>();
  const put = (link: { data?: Json | undefined }, data: Json | undefined) =>
    (link.data = data);
  try {
    for (const [link, data] of links) {
      if (!own.has(link)) own.set(link, link.data);
      put(link, data);
    }
    return work();
  } finally {
    for (const [link, data] of own) put(link, data);
  }
}

type LookupMemoLike = {
  entries: Map<string, unknown[]>;
  order: [string, unknown[]][];
  head: number;
  stored: number;
};
type Saved = Map<string, { ref: unknown; copy: unknown }>;
/**
 * The state setup left (saveState), kept for a later run's resolver, and
 * what the resolver's weak maps hold for its fields and their members (the
 * lazy caches' traces and heights, places' namespace parents): a weak map
 * cannot be listed, so its other entries are not kept (setup makes none:
 * the kept-setup compare checks it).
 */
export interface SetupSnapshot {
  fields: Saved;
  weak: Map<string, Map<object, unknown>>;
  /**
   * How much the JSON text of its symbols' data grew (or shrank) since it was
   * measured: a run that reuses it sets each symbol's data in place
   * (index-phases.ts), and the kept process counts this on top of the
   * measure it keeps (resident-process.ts).
   */
  dataBytes: number;
}

/**
 * About the bytes JSON text of a kept setup would take, each object it
 * holds counted once: the unit a kept process's facts are counted in
 * (resident-process.ts). Its saved copies, the containers it puts them back
 * into (empty between runs: releaseSetup) and what its weak maps hold.
 */
export function setupBytes(snapshot: SetupSnapshot): number {
  const seen = new Set<object>();
  const stack: object[] = [];
  let bytes = 0;
  // A value's own bytes; an object's members are added once it is taken
  // from the stack. Without the iterators' entry arrays or Object.entries'
  // pairs: the walk meets about a million objects on a large workspace.
  const add = (value: unknown) => {
    if (typeof value === "string") bytes += value.length + 2;
    else if (typeof value === "number") bytes += numberLength(value);
    else if (typeof value === "bigint") bytes += String(value).length;
    else if (typeof value === "boolean") bytes += 5;
    else if (value === null) bytes += 4;
    else if (typeof value === "object" && !seen.has(value)) {
      seen.add(value);
      bytes += 2;
      stack.push(value);
    }
  };
  const entry = (v: unknown, k: unknown) => {
    bytes += 2;
    add(k);
    add(v);
  };
  const item = (v: unknown) => {
    bytes += 1;
    add(v);
  };
  for (const [key, { ref, copy }] of snapshot.fields) {
    add(key);
    add(ref);
    add(copy);
  }
  for (const [key, held] of snapshot.weak) {
    add(key);
    add(held);
  }
  for (let value = stack.pop(); value; value = stack.pop())
    if (value instanceof Map) value.forEach(entry);
    else if (value instanceof Set) value.forEach(item);
    else if (Array.isArray(value))
      for (let i = 0; i < value.length; i++) item(value[i]);
    else if (!(value instanceof WeakMap || value instanceof WeakSet))
      for (const key in value) {
        bytes += key.length + 4;
        add((value as Record<string, unknown>)[key]);
      }
  return bytes;
}

/** A number's length as JSON-like text: its digits, without making it. */
function numberLength(n: number): number {
  if (!(n >= 0 && n < 1e9 && n % 1 === 0)) return String(n).length;
  let length = 1;
  for (let at = 10; n >= at; at *= 10) length++;
  return length;
}

function saveSetup(st: RustResolver): SetupSnapshot {
  const fields = saveState(st);
  // Its weak maps are made anew from `weak` on each use (restoreSetup):
  // the ones this run goes on filling are not kept.
  for (const [key, { ref }] of fields)
    if (ref instanceof WeakMap)
      fields.set(key, { ref: undefined, copy: undefined });
  // The resolver's fields and their members (places, scopes, ...).
  const keys = new Set<object>();
  const add = (value: unknown) => {
    if (value && typeof value === "object") keys.add(value);
  };
  for (const value of Object.values(st)) {
    if (value instanceof WeakMap) continue;
    add(value);
    if (value instanceof Map)
      for (const [k, v] of value as Map<unknown, unknown>) {
        add(k);
        add(v);
      }
    else if (value instanceof Set || Array.isArray(value))
      for (const v of value as Iterable<unknown>) add(v);
  }
  const weak = new Map<string, Map<object, unknown>>();
  for (const [key, map] of Object.entries(st) as [string, unknown][]) {
    if (!(map instanceof WeakMap)) continue;
    const held = new Map<object, unknown>();
    for (const value of keys)
      if (map.has(value)) held.set(value, member(map.get(value)));
    weak.set(key, held);
  }
  return { fields, weak, dataBytes: 0 };
}

/**
 * The resolver's own inputs: a kept setup stands for another run, whose
 * context, callbacks and decision scope are its own.
 */
const RUN_INPUTS = new Set([
  "ctx",
  "uncertain",
  "markPresence",
  "markConditions",
  "derived",
  "libraryAudit",
  "annotate",
  "markScopeResult",
  "scopeAudit",
  "decide",
]);

/**
 * A kept setup's containers emptied once a run that used them ends, and a
 * lookup memo's counters set back to its copy's: the next use puts its
 * copies back into them (restoreState). So after every run the setup holds
 * the same, and its size counted once stays exact.
 */
function releaseSetup(snapshot: SetupSnapshot) {
  for (const { ref, copy } of snapshot.fields.values())
    if (ref instanceof Map || ref instanceof Set) ref.clear();
    else if (Array.isArray(ref)) ref.length = 0;
    else if (isMemo(ref)) {
      ref.entries.clear();
      ref.order.length = 0;
      ref.head = (copy as LookupMemoLike).head;
      ref.stored = (copy as LookupMemoLike).stored;
    }
}

/** A kept setup put into a new run's resolver, its inputs left as they are. */
function restoreSetup(st: RustResolver, snapshot: SetupSnapshot) {
  const own = new Map(
    [...RUN_INPUTS].map((key) => [
      key,
      (st as unknown as Record<string, unknown>)[key],
    ]),
  );
  restoreState(st, snapshot.fields);
  const fields = st as unknown as Record<string, unknown>;
  for (const [key, value] of own) fields[key] = value;
  // The kept weak maps also hold what the last run's decisions added: this
  // run's start with only what setup left.
  for (const [key, held] of snapshot.weak) {
    const map = new WeakMap<object, unknown>();
    for (const [container, value] of held) map.set(container, member(value));
    fields[key] = map;
  }
}

const isMemo = (value: unknown): value is LookupMemoLike =>
  !!value &&
  typeof value === "object" &&
  (value as LookupMemoLike).entries instanceof Map &&
  Array.isArray((value as LookupMemoLike).order);

/** A container's members, copied one level deep. */
const member = (value: unknown) =>
  value instanceof Map
    ? new Map(value)
    : value instanceof Set
      ? new Set(value)
      : Array.isArray(value)
        ? value.slice()
        : value;

function copyMemo(memo: LookupMemoLike) {
  const lists = new Map<unknown[], unknown[]>();
  const entries = new Map<string, unknown[]>();
  for (const [key, variants] of memo.entries) {
    const list = variants.slice();
    lists.set(variants, list);
    entries.set(key, list);
  }
  return {
    entries,
    order: memo.order.map(
      ([key, variants]) =>
        [key, lists.get(variants) ?? variants] as [string, unknown[]],
    ),
    head: memo.head,
    stored: memo.stored,
  };
}

/**
 * Every field of the resolver but its input and callbacks, with each
 * container's contents copied: a Map's or Set's members, an array's items,
 * and a lookup memo's variant lists.
 */
function saveState(st: RustResolver): Saved {
  const saved: Saved = new Map();
  for (const [key, value] of Object.entries(st) as [string, unknown][]) {
    if (key === "ctx" || typeof value === "function") continue;
    const copy =
      value instanceof Map
        ? new Map([...value].map(([k, v]) => [k, member(v)]))
        : value instanceof Set
          ? new Set(value)
          : Array.isArray(value)
            ? value.map(member)
            : isMemo(value)
              ? copyMemo(value)
              : value;
    saved.set(key, { ref: value, copy });
  }
  return saved;
}

/** Puts every saved field back, each container in place. */
function restoreState(st: RustResolver, saved: Saved) {
  const fields = st as unknown as Record<string, unknown>;
  for (const key of Object.keys(st))
    if (!saved.has(key) && key !== "ctx" && typeof fields[key] !== "function")
      delete fields[key];
  for (const [key, { ref, copy }] of saved) {
    fields[key] = ref;
    if (ref instanceof Map) {
      ref.clear();
      for (const [k, v] of copy as Map<unknown, unknown>) ref.set(k, v);
    } else if (ref instanceof Set) {
      ref.clear();
      for (const v of copy as Set<unknown>) ref.add(v);
    } else if (Array.isArray(ref)) {
      ref.length = 0;
      for (const v of copy as unknown[]) ref.push(v);
    } else if (isMemo(ref)) {
      // Its own variant lists, which its lookups append to: the saved ones
      // stay as saved (a kept setup puts them back on each use).
      const from = copyMemo(copy as LookupMemoLike);
      ref.entries.clear();
      for (const [k, v] of from.entries) ref.entries.set(k, v);
      ref.order.length = 0;
      for (const slot of from.order) ref.order.push(slot);
      ref.head = from.head;
      ref.stored = from.stored;
    }
  }
}
