// SPDX-License-Identifier: MIT
/**
 * C-45: an index session, for a process that indexes the same project more
 * than once (an MCP server, Studio, a resident index process). It owns the
 * language modules, loaded once, and state a module may keep from one index
 * run to the next. Nothing it keeps decides a result unless it is proved
 * still valid:
 *
 * - A module reads kept state by name with a validity key it computes from
 *   its own inputs (content hashes, its settings). A value set under another
 *   key is not returned.
 * - The session's state belongs to one project, store and configuration (the
 *   module ids, versions and claims, and the index settings), and to the
 *   store as the session's last run completed it. A run compares the store's
 *   completion record with the one the session recorded after its last
 *   completed run. Every graph write by anyone deletes that
 *   record (C-22, C-27), and a record written by another completed run
 *   proves the store equals a cold index of the inputs it records. If the
 *   record differs, or the project, store or configuration does, everything
 *   kept is dropped.
 * - A run whose files changed while it ran finishes and publishes no
 *   completion. The session then records what the store says it was left at
 *   (its sequence, which every write by anyone moves on, and that run's
 *   mark): a store without a completion that says the same is as it was.
 * - The completion record is compared once, as the run's ownership baseline
 *   read it (`confirmRun`), in the same snapshot as the data version and mark
 *   its ownership checks start from. A run by another process that
 *   completes before that is caught by it; one after it, by the run's own
 *   ownership checks. Nothing kept is readable before `confirmRun`, and a run
 *   that never confirms keeps only what it sets itself (`completeRun` replaces
 *   everything), so no earlier comparison is needed (C-55 review: an
 *   earlier one, when the run began, could not change any outcome).
 * - A confirmed run takes what was kept: a module reads it, and only what
 *   the run `set`s again (or anew) is kept after it, or all of it for a
 *   module that has nothing to do in the run (`keepAll`). A module must treat a
 *   kept value as immutable, or `set` the value it changed; a TAKEN value
 *   changed in place and not set again is not kept. A value is kept by
 *   reference, as the object stands when the run completes: a module must
 *   not change a value after setting it, because a later change in the
 *   same run is kept under a key that no longer describes it.
 * - Values set during a run are kept only if the run completes (its
 *   completion record is written, or would be but for files that changed).
 *   A run that fails, is aborted or is taken over keeps nothing it set, and
 *   the session drops what it had.
 * - Each module keeps at most `maxValuesPerModule` names; setting another
 *   drops the oldest.
 * - A value set with `save` is also saved for the next session on the
 *   store, which takes it only for the same completion (session-saved.ts).
 * - A value that holds a resource (a worker, say) gives `Symbol.dispose`:
 *   the session calls it once the value is no longer kept, whether it was
 *   dropped, replaced, evicted, not set again by a completed run, or held
 *   by a run that did not complete. The session bounds kept state by count, not by
 *   bytes: an embedder must bound the memory of the process (the MCP server
 *   ends a worker whose resting heap exceeds its bound, C-48).
 *   `dropSession` releases everything.
 *
 * The session holds no store connection or lock between runs: every run is
 * an ordinary index run with its own ownership checks.
 */
import { KEPT_INPUT, keptInputBytes } from "./kept-input.js";
import { discoverLanguages, type LanguageRegistry } from "./registry.js";

/** A module's view of the state kept for it. */
export interface KeptState {
  /** The value kept under `name` by the last completed run, if it was kept with `key`. */
  get(name: string, key: string): unknown;
  /**
   * Keeps `value` under `name` and `key` from the end of this run, if the
   * run completes. `save`: the next session on the store may start from it
   * too (session-saved.ts); the value must be plain JSON, and the module
   * must check it as it checks a kept one, never trust it more.
   */
  set(
    name: string,
    key: string,
    value: unknown,
    options?: {
      save?: boolean;
      /** Only while the module's decoded inputs are kept too (kept-input.ts):
       * the value shares data with them, and their size is what is measured. */
      withInput?: boolean;
    },
  ): void;
  /**
   * As `get`, and neither the session nor this run holds the value after:
   * it lives only as long as the module keeps it (or sets it again).
   */
  take(name: string, key: string): unknown;
  /** Keeps on all that was kept for the module: nothing that it reads has
   * changed, so it does not run and sets nothing again. */
  keepAll(): void;
  /**
   * The module has let go of what it took and starts work that must not
   * grow over it (a full analysis): the session collects the memory now,
   * where it was given a collector.
   */
  release(): void;
  /**
   * The bound, in bytes of stored JSON, on a project's program (its decoded
   * facts, a resolver's state) a module may keep. Absent where nothing of
   * the kind may be kept: only a session in a process of its own, which
   * ends when idle (the sync child process), sets it.
   */
  readonly programBytes?: number;
}
export interface Kept {
  key: string;
  value: unknown;
  /** Saved for the next session on the store (`KeptState.set`). */
  save?: true;
  /** Dropped where the module's inputs are not kept (`KeptState.set`). */
  withInput?: true;
}
type KeptMaps = Iterable<ReadonlyMap<string, Kept>>;
const valuesOf = (maps: KeptMaps): unknown[] =>
  [...maps].flatMap((map) => [...map.values()].map((entry) => entry.value));
/** Disposes each of `values` that is not still `kept`, once. */
function release(values: Iterable<unknown>, kept: ReadonlySet<unknown>): void {
  for (const value of new Set(values)) {
    if (kept.has(value)) continue;
    const dispose = (value as { [Symbol.dispose]?: unknown } | null)?.[
      Symbol.dispose
    ];
    if (typeof dispose !== "function") continue;
    try {
      (dispose as () => void).call(value);
    } catch {
      // Releasing a resource never fails the run that let it go.
    }
  }
}
/** The project, store and configuration a session's kept state belongs to. */
export interface SessionScope {
  root: string;
  store: string;
  projectId: string;
  configuration: unknown;
  settings: unknown;
}

/** A session's state (see above); the functions below act on it. */
export interface IndexSession {
  /** True when the session was given a registry (tests): no production shortcut applies. */
  readonly injectedRegistry: boolean;
  loaded: Promise<LanguageRegistry> | undefined;
  scopeKey: string | undefined;
  /** The completion its last run published; null: none, and `left` is what
   * the store said after it. */
  completion: string | null | undefined;
  left: string | undefined;
  readonly kept: Map<string, Map<string, Kept>>;
  readonly maxValues: number;
  /** C-55: the limit on kept module inputs, when not the default. */
  readonly keptInputBytes?: number;
  /** The bound on a kept program (KeptState.programBytes), when one may be kept. */
  readonly programBytes?: number;
  /** Module discoveries, runs begun, and times something kept was dropped. */
  readonly counts: { loads: number; runs: number; dropped: number };
  /** A full garbage collection of the session's thread, if it has one. */
  readonly collect?: () => void;
  /** Where the session saves what it keeps for the next (session-saved.ts). */
  saved?: SavedPlace | undefined;
}
/** A session's saved state file, and the body it last wrote or read. */
export interface SavedPlace {
  /** The store it is for (its path and project id). */
  readonly store: string;
  readonly folder: string;
  /** The file's name stem, from the store's path and project id. */
  readonly stem: string;
  last?: { name: string; entries: SavedEntry[] } | undefined;
}
/** A saved value: the module (id and version), name, key and value. */
export type SavedEntry = [
  module: string,
  name: string,
  key: string,
  value: unknown,
];

export function indexSession(
  options: {
    registry?: LanguageRegistry;
    maxValuesPerModule?: number;
    /**
     * C-55: above this many bytes of stored JSON no input is kept (default:
     * `keptInputBytes`, or `programBytes` where that is more: a session that
     * may keep a program may keep a module's decoded inputs of that size).
     */
    keptInputBytes?: number;
    /** KeptState.programBytes; absent: no program is kept. */
    programBytes?: number;
    /** A full garbage collection of the session's thread (`release`). */
    collect?: () => void;
  } = {},
): IndexSession {
  const inputBytes =
    options.keptInputBytes ??
    (options.programBytes !== undefined
      ? Math.max(keptInputBytes, options.programBytes)
      : undefined);
  return {
    injectedRegistry: !!options.registry,
    loaded: options.registry ? Promise.resolve(options.registry) : undefined,
    scopeKey: undefined,
    completion: undefined,
    left: undefined,
    kept: new Map(),
    // C-56: Go keeps five names (its inputs, and the implements decisions
    // of two builds in two resolver modes).
    maxValues: options.maxValuesPerModule ?? 8,
    ...(inputBytes !== undefined ? { keptInputBytes: inputBytes } : {}),
    ...(options.programBytes !== undefined
      ? { programBytes: options.programBytes }
      : {}),
    counts: { loads: 0, runs: 0, dropped: 0 },
    ...(options.collect ? { collect: options.collect } : {}),
  };
}
/** The language modules, discovered once per session. */
export function sessionRegistry(
  session: IndexSession,
): Promise<LanguageRegistry> {
  if (!session.loaded) {
    session.counts.loads++;
    session.loaded = discoverLanguages();
  }
  return session.loaded;
}
/** Releases everything kept. */
export function dropSession(session: IndexSession): void {
  if (session.kept.size || session.scopeKey !== undefined)
    session.counts.dropped++;
  const gone = valuesOf(session.kept.values());
  session.kept.clear();
  session.scopeKey = undefined;
  session.completion = undefined;
  session.left = undefined;
  release(gone, new Set());
}
/** Every value the session keeps now. */
export function keptValues(session: IndexSession): Set<unknown> {
  return new Set(valuesOf(session.kept.values()));
}
/**
 * Begins a run on `scope`. Everything kept is dropped unless the scope is
 * the session's; the completion record is checked by `confirmRun`.
 */
export function beginSessionRun(
  session: IndexSession,
  scope: SessionScope,
): SessionRun {
  session.counts.runs++;
  const scopeKey = JSON.stringify(scope);
  if (session.scopeKey !== scopeKey) dropSession(session);
  return {
    session,
    scopeKey,
    pending: new Map(),
    settled: false,
    taken: undefined,
  };
}
/**
 * Confirms a run against the completion record its baseline read, or without
 * one against what the store was left at: drops everything unless it is what the
 * last completed run left, then hands what was kept to the run.
 */
function takeKept(
  session: IndexSession,
  completion: string | null,
  left: string | undefined,
): Map<string, Map<string, Kept>> {
  if (
    session.completion !== completion ||
    (completion === null && (left === undefined || session.left !== left))
  )
    dropSession(session);
  const taken = new Map(session.kept);
  session.kept.clear();
  return taken;
}
function commitKept(
  session: IndexSession,
  scopeKey: string,
  completion: string | null,
  left: string | undefined,
  pending: ReadonlyMap<string, ReadonlyMap<string, Kept>>,
): void {
  if (session.scopeKey !== undefined && session.scopeKey !== scopeKey)
    dropSession(session);
  const discarded = valuesOf(session.kept.values());
  session.kept.clear();
  for (const [module, values] of pending) {
    const map = new Map<string, Kept>();
    for (const [name, entry] of values) {
      if (entry.withInput && !values.has(KEPT_INPUT)) {
        discarded.push(entry.value);
        continue;
      }
      map.delete(name);
      map.set(name, entry);
      while (map.size > session.maxValues) {
        const oldest = map.keys().next().value!;
        discarded.push(map.get(oldest)!.value);
        map.delete(oldest);
      }
    }
    session.kept.set(module, map);
  }
  session.scopeKey = scopeKey;
  session.completion = completion;
  session.left = left;
  release(discarded, keptValues(session));
}

/** One index run of a session: what modules read and set during it. */
export interface SessionRun {
  readonly session: IndexSession;
  readonly scopeKey: string;
  readonly pending: Map<string, Map<string, Kept>>;
  settled: boolean;
  /** What was kept, once `confirmRun` has proved it; nothing before. */
  taken: Map<string, Map<string, Kept>> | undefined;
}
/** The kept state of one module, namespaced by its id and version. */
export function runKept(
  run: SessionRun,
  id: string,
  version: string,
): KeptState {
  const module = `${id}\u0000${version}`;
  return {
    get: (name, key) => {
      const own = run.pending.get(module)?.get(name);
      if (own) return own.key === key ? own.value : undefined;
      const entry = run.taken?.get(module)?.get(name);
      return entry && entry.key === key ? entry.value : undefined;
    },
    take: (name, key) => {
      const own = run.pending.get(module);
      const entry = own?.get(name) ?? run.taken?.get(module)?.get(name);
      own?.delete(name);
      run.taken?.get(module)?.delete(name);
      return entry && entry.key === key ? entry.value : undefined;
    },
    keepAll: () => {
      const kept = !run.settled && run.taken?.get(module);
      if (kept)
        run.pending.set(
          module,
          new Map([...kept, ...(run.pending.get(module) ?? [])]),
        );
    },
    release: () => run.session.collect?.(),
    set: (name, key, value, options) => {
      if (run.settled) return;
      const map = run.pending.get(module) ?? new Map<string, Kept>();
      map.set(name, {
        key,
        value,
        ...(options?.save ? { save: true } : {}),
        ...(options?.withInput ? { withInput: true } : {}),
      });
      run.pending.set(module, map);
    },
    ...(run.session.programBytes !== undefined
      ? { programBytes: run.session.programBytes }
      : {}),
  };
}
/**
 * The completion record as the run's ownership baseline read it (null for
 * none), and what the store was left at. Until this is called nothing kept
 * is readable; called again, it changes nothing.
 */
export function confirmRun(
  run: SessionRun,
  completion: string | null,
  left?: string,
): void {
  if (run.settled || run.taken) return;
  run.taken = takeKept(run.session, completion, left);
}
/** The run completed with this completion record, or with none and the store
 * as `left` says (see above): its values are kept. */
export function completeRun(
  run: SessionRun,
  completion: string | null,
  left?: string,
): void {
  if (run.settled) return;
  run.settled = true;
  // What the run took and did not set again is not kept after it.
  const taken = valuesOf(run.taken?.values() ?? []);
  commitKept(run.session, run.scopeKey, completion, left, run.pending);
  run.pending.clear();
  run.taken = undefined;
  release(taken, keptValues(run.session));
}
/** The run did not complete: nothing it set is kept, nor what was kept before. */
export function abandonRun(run: SessionRun): void {
  if (run.settled) return;
  run.settled = true;
  const gone = [
    ...valuesOf(run.pending.values()),
    ...valuesOf(run.taken?.values() ?? []),
  ];
  run.pending.clear();
  run.taken = undefined;
  dropSession(run.session);
  release(gone, new Set());
}
