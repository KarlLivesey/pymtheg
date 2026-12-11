// SPDX-License-Identifier: MIT
/**
 * The analysis pass and the resolve pass from one setup and one decision
 * loop. The two passes differ only after that loop: the resolve pass adds
 * the derived links and looks up a library target for every eligible site,
 * while the analysis pass reports why links stay open. Each tail starts from
 * the state the loop left, as in its own pass: the resolver's state is saved
 * after the loop and put back between the tails, because a lookup that meets
 * a cut can answer differently once other lookups have run.
 */
import type {
  AddedLink,
  GraphLink,
  Json,
  LinkResolution,
} from "../../types.js";
import { decideLoop, finishDecisions } from "./resolve-decide.js";
import { retryAndReport } from "./resolve-retry.js";
import { RustResolver } from "./resolve-state.js";
import { libraryTraitImplMethods } from "./resolve-trait-objects.js";
import { setUpResolver, type resolveRust } from "./resolve.js";
import { markLinkConditions } from "./resolve-layout.js";
import { markSymbolPresence } from "./resolve-scope-effects.js";

type Callbacks = {
  -readonly [K in
    | "uncertain"
    | "annotate"
    | "markScopeResult"
    | "derived"]: RustResolver[K];
};

/**
 * The analysis pass's resolutions, with its callbacks called as that pass
 * calls them, and the resolve pass's resolutions, derived links and the
 * lookup cuts its decisions met. For a scope (C-36), `outside` holds each
 * other file's link with its data as the resolve pass reads it (stored):
 * its tail reads them so.
 */
export function resolveRustTwice(
  args: Parameters<typeof resolveRust>,
  outside?: ReadonlyMap<GraphLink, Json | undefined>,
  /**
   * The kept process's setup (index-phases.ts): `reuse` stands for this
   * run's setup, `keep` receives the setup this run made, and `check`
   * compares a reused setup with a fresh one (the test suite's and the
   * fuzzer's guard).
   */
  setup?: Setup,
): Twice {
  // The setup this run used or made: once the run ends, what it added to
  // the setup's containers is let go, so the setup holds only what it held
  // when it was made (setupBytes); each use fills them again from its copies.
  let used = setup?.reuse;
  try {
    return twice(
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
  /**
   * Brings the restored `reuse` to this run's facts (setup-patch.ts), or
   * declines before changing anything: the run then makes its own setup.
   */
  patch?: (st: RustResolver, snapshot: SetupSnapshot) => boolean;
  keep?: (snapshot: SetupSnapshot) => void;
  check?: (st: RustResolver) => void;
};
type Twice = {
  analysis: LinkResolution[];
  resolved: LinkResolution[];
  derived: AddedLink[];
  resolveDecisionCuts: number;
  /** The kept setup stood for this run's (patched or not). */
  setupReused: boolean;
};

function twice(
  args: Parameters<typeof resolveRust>,
  outside: ReadonlyMap<GraphLink, Json | undefined> | undefined,
  setup: Setup | undefined,
): Twice {
  // The links whose conditions the analysis decides: the resolve pass reads
  // them back with those conditions, so its tail reads them so too.
  const gates = new Map<GraphLink, string[]>();
  args = [...args] as Parameters<typeof resolveRust>;
  const [, , , markConditions] = args;
  args[3] = (link, conditions) => {
    gates.set(link, conditions);
    markConditions?.(link, conditions);
  };
  let st = new RustResolver(...args);
  if (!st.uncertain || st.derived || st.libraryAudit || st.scopeAudit)
    throw Error("resolveRustTwice takes the analysis pass's arguments");
  let setupReused = false;
  if (setup?.reuse) {
    restoreSetup(st, setup.reuse);
    setupReused = setup.patch?.(st, setup.reuse) ?? true;
    if (!setupReused) st = new RustResolver(...args);
  }
  if (setupReused) {
    // What setup reports to the analysis is this run's.
    markLinkConditions(st);
    markSymbolPresence(st);
    setup?.check?.(st);
  } else {
    setUpResolver(st);
    setup?.keep?.(saveSetup(st));
  }
  st.bothTails = true;
  decideLoop(st);
  st.bothTails = false;
  const saved = saveState(st);
  const passes = st as unknown as Callbacks;
  const analysis = {
    uncertain: st.uncertain,
    annotate: st.annotate,
    markScopeResult: st.markScopeResult,
  };
  // The resolve pass: no analysis callbacks, every library site.
  const derived: AddedLink[] = [];
  passes.uncertain = undefined;
  passes.annotate = undefined;
  passes.markScopeResult = undefined;
  passes.derived = (link) => derived.push(link);
  st.missing = undefined;
  // Each link's data is set for this pass and restored after it, whatever
  // fails: the links are the caller's (the kept process reuses them).
  const plain = new Map<GraphLink, Json | undefined>();
  let resolved: LinkResolution[];
  let resolveDecisionCuts: number;
  try {
    for (const [link, conditions] of gates) {
      plain.set(link, link.data);
      // Assigned over the existing key, as the analysis writes it.
      (link as { data?: Json | undefined }).data = {
        ...(link.data as Record<string, Json>),
        conditions,
      };
    }
    for (const [link, data] of outside ?? []) {
      if (!plain.has(link)) plain.set(link, link.data);
      (link as { data?: Json | undefined }).data = data;
    }
    finishDecisions(st);
    const decided = retryAndReport(st);
    resolveDecisionCuts = st.decide?.decisionCuts ?? 0;
    libraryTraitImplMethods(st, decided, passes.derived);
    resolved = [...decided];
  } finally {
    for (const [link, data] of plain)
      (link as { data?: Json | undefined }).data = data;
  }
  restoreState(st, saved);
  Object.assign(passes, analysis, { derived: undefined });
  // The analysis pass: its own library sites only.
  const own = st.librarySites.filter((site) => !site.resolveOnly);
  st.librarySites.length = 0;
  for (const site of own) st.librarySites.push(site);
  finishDecisions(st);
  return {
    analysis: [...retryAndReport(st)],
    resolved,
    derived,
    resolveDecisionCuts,
    setupReused,
  };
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
 * A field's value with its contents copied: a Map's or Set's members, an
 * array's items, and a lookup memo's variant lists.
 */
const contentsOf = (value: unknown) =>
  value instanceof Map
    ? new Map([...value].map(([k, v]) => [k, member(v)]))
    : value instanceof Set
      ? new Set(value)
      : Array.isArray(value)
        ? value.map(member)
        : isMemo(value)
          ? copyMemo(value)
          : value;

/** Every field of the resolver but its input and callbacks, copied. */
function saveState(st: RustResolver): Saved {
  const saved: Saved = new Map();
  for (const [key, value] of Object.entries(st) as [string, unknown][]) {
    if (key === "ctx" || typeof value === "function") continue;
    saved.set(key, { ref: value, copy: contentsOf(value) });
  }
  return saved;
}

/**
 * A kept setup's copies of some fields saved again from a resolver it was
 * restored into and patched (setup-patch.ts): later uses restore those.
 */
export function resaveFields(
  snapshot: SetupSnapshot,
  st: RustResolver,
  keys: readonly (keyof RustResolver)[],
) {
  for (const key of keys) {
    const value: unknown = st[key];
    snapshot.fields.set(key, { ref: value, copy: contentsOf(value) });
  }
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
