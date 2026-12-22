// SPDX-License-Identifier: MIT
// The scoped Rust analysis run in a child process kept between the runs of
// an index session (resident.ts). It keeps every input file's decoded
// facts, by path, as the run's read gave them: a later run sends only the
// facts of the paths that changed since that read, and decodes only those.
// A process of its own, so ending it gives its memory back to the system
// (a worker thread's heap pages would stay in the session's process).
// Its resolver setup, then its caches (stored links, labels), count against
// the session's bound beside the facts; what does not fit is dropped and
// the process kept.
import "../../../shared/quiet-warnings.js";
import { guard } from "../../kept-input.js";
import { prepareDependencyParser } from "./dependency-facts.js";
import { analyzeScopedOnly } from "./index-phases.js";
import type { WordFilters } from "./name-delta.js";
import { setupBytes } from "./analyze-and-resolve.js";
import type { ResidentMessage, ResidentRequest } from "./resident.js";
import type { KeptSetup, PerFileResults } from "./index-input.js";

type Record = { path: string; module: string; result: unknown };
let kept = new Map<string, Record>();
// Each kept record's analysis input and identities (index-phases.ts),
// dropped with the record.
const perFile: PerFileResults = new WeakMap();
// Each kept record's word filter (name-delta.ts), dropped with the record:
// an edit that changes a name reads only the facts that may spell it.
const wordFilters: WordFilters = new WeakMap();
// The resolver setup kept from one run to the next (index-phases.ts).
// Once it did not fit, this process keeps none: each run makes its own, as
// a run without a kept process does.
let keptSetup: KeptSetup | undefined = {};
// Each kept value's serialized size (the setup, index-phases.ts `stored`,
// a file's labelled facts), in the unit the facts are counted in, measured
// once per value.
const cacheSizes = new WeakMap<object, number>();
// Once its caches did not fit, this process keeps none: each run makes the
// ones it reads, as a run without a kept process does.
let cacheDropped = false;
const ready = prepareDependencyParser();
/** Settles once the message is written; rejects when it cannot be sent. */
const send = (message: ResidentMessage) =>
  new Promise<void>((resolve, reject) => {
    process.send!(message, (error: Error | null) =>
      error ? reject(error) : resolve(),
    );
  });
// Its parent gone (ended in any way), it has nothing more to do.
process.on("disconnect", () => process.exit(0));

/** A kept value's serialized size, measured once. */
function sizeOf<T extends object>(value: T, measure: (value: T) => number) {
  let size = cacheSizes.get(value);
  if (size === undefined) {
    size = measure(value);
    cacheSizes.set(value, size);
  }
  return size;
}

/**
 * The kept resolver setup, then the kept records' caches (stored links,
 * labels, word filters), counted against the room the facts leave in the bound, and each
 * dropped (for this process's life) when above the room left to it. The
 * setup first: it spares an edit the most work.
 */
function keepCache(room: number) {
  const snapshot = keptSetup?.snapshot;
  // Measured once, with its symbols' data as it stands then; the runs that
  // reused it since set their data in place and counted the change.
  if (snapshot && !cacheSizes.has(snapshot)) snapshot.dataBytes = 0;
  const setup = snapshot
    ? sizeOf(snapshot, setupBytes) + snapshot.dataBytes
    : 0;
  const setupDropped = setup > room;
  if (setupDropped) keptSetup = undefined;
  else room -= setup;
  const entries = [...kept.values()].map((record) =>
    perFile.get(record.result as object),
  );
  let cacheBytes = 0;
  const add = (value: object | null | undefined) => {
    if (value)
      cacheBytes += sizeOf(value, (v) => Buffer.byteLength(JSON.stringify(v)));
  };
  if (!cacheDropped) {
    for (const entry of entries) {
      add(entry?.stored);
      add(entry?.labels?.result);
    }
    for (const { result } of kept.values())
      cacheBytes += wordFilters.get(result as object)?.byteLength ?? 0;
  }
  const dropped = !cacheDropped && cacheBytes > room;
  if (dropped) cacheDropped = true;
  if (cacheDropped) {
    for (const entry of entries) {
      if (!entry) continue;
      delete entry.stored;
      delete entry.labels;
    }
    for (const { result } of kept.values())
      wordFilters.delete(result as object);
  }
  return {
    setupBytes: setupDropped ? 0 : setup,
    setupDropped,
    cacheBytes,
    dropped,
  };
}

function run({ context, paths, reuse }: ResidentRequest) {
  const { facts, ...rest } = context;
  // Kept facts are never changed (the test suite freezes them).
  const decoded = new Map(
    (facts ?? []).map(({ path, module, result }) => [
      path,
      { path, module, result: guard(JSON.parse(result) as unknown) },
    ]),
  );
  const records = new Map<string, Record>();
  for (const path of paths) {
    const record = decoded.get(path) ?? (reuse ? kept.get(path) : undefined);
    if (!record) throw Error(`Rust resident analysis has no facts for ${path}`);
    records.set(path, record);
  }
  kept = records;
  return analyzeScopedOnly({
    ...rest,
    files: [...rest.files, ...records.values()] as typeof rest.files,
    perFile,
    ...(keptSetup ? { keptSetup } : {}),
    ...(cacheDropped ? {} : { wordFilters }),
  });
}

process.on("message", (message: { kind: "run"; request: ResidentRequest }) => {
  void ready
    .then(() => {
      const result = run(message.request);
      return send({
        kind: "done",
        result,
        ...keepCache(message.request.cacheRoom),
      });
    })
    // An answer that cannot be sent is reported as an error; when that
    // cannot be sent either, the process ends: the parent sees its exit.
    .catch((error: unknown) =>
      send({
        kind: "error",
        message: error instanceof Error ? error.message : String(error),
      }).catch(() => process.exit(1)),
    );
});
