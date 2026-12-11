// SPDX-License-Identifier: MIT
// The scoped Rust analysis run in a child process kept between the runs of
// an index session (resident.ts). It keeps every input file's decoded
// facts, by path, as the run's read gave them: a later run sends only the
// facts of the paths that changed since that read, and decodes only those.
// A process of its own, so ending it gives its memory back to the system
// (a worker thread's heap pages would stay in the session's process).
// Its resolver setup, then its caches (stored links, labels), count against
// the session's bound beside the facts; what does not fit is dropped and
// the process kept. They are measured once a run's answer is sent, so the
// measure is not part of the edit's time, and before the next run starts.
import "../../../shared/quiet-warnings.js";
import { guard } from "../../kept-input.js";
import { prepareDependencyParser } from "./dependency-facts.js";
import { analyzeScopedOnly } from "./index-phases.js";
import { setupBytes } from "./resolve-twice.js";
import type {
  KeptSizes,
  ResidentMessage,
  ResidentRequest,
} from "./resident.js";
import type { KeptSetup, PerFileResults } from "./index-input.js";

type Record = { path: string; module: string; result: unknown };
let kept = new Map<string, Record>();
// Each kept record's analysis input and identities (index-phases.ts),
// dropped with the record.
const perFile: PerFileResults = new WeakMap();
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
const send = (message: ResidentMessage) => process.send!(message);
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
 * labels), counted against the room the facts leave in the bound, and each
 * dropped (for this process's life) when above the room left to it. The
 * setup first: it spares an edit the most work.
 */
function keepCache(room: number): KeptSizes {
  const snapshot = keptSetup?.snapshot;
  const setup = snapshot ? sizeOf(snapshot, setupBytes) : 0;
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
  if (!cacheDropped)
    for (const entry of entries) {
      add(entry?.stored);
      add(entry?.labels?.result);
    }
  const dropped = !cacheDropped && cacheBytes > room;
  if (dropped) cacheDropped = true;
  if (cacheDropped)
    for (const entry of entries) {
      if (!entry) continue;
      delete entry.stored;
      delete entry.labels;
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
  });
}

// What the last run kept, measured after its answer was sent: the next run
// waits for it, so it starts with only what fits.
let measured: Promise<KeptSizes | undefined> = Promise.resolve(undefined);

process.on("message", (message: { kind: "run"; request: ResidentRequest }) => {
  void ready
    .then(async () => {
      const lastKept = await measured;
      const result = run(message.request);
      measured = new Promise((resolve, reject) =>
        process.send!(
          { kind: "done", result, lastKept } satisfies ResidentMessage,
          (error: Error | null) => {
            if (error) reject(error);
            else
              try {
                resolve(keepCache(message.request.cacheRoom));
              } catch (failed) {
                reject(
                  failed instanceof Error ? failed : Error(String(failed)),
                );
              }
          },
        ),
      );
      // A failed measure fails the next run (above), not this process.
      measured.catch(() => {});
    })
    .catch((error: unknown) =>
      send({
        kind: "error",
        message: error instanceof Error ? error.message : String(error),
      }),
    );
});
