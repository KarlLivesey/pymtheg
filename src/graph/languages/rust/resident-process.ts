// SPDX-License-Identifier: MIT
// The scoped Rust analysis run in a child process kept between the runs of
// an index session (resident.ts). It keeps every input file's decoded
// facts, by path, as the run's read gave them: a later run sends only the
// facts of the paths that changed since that read, and decodes only those.
// A process of its own, so ending it gives its memory back to the system
// (a worker thread's heap pages would stay in the session's process).
// Its stored-link cache counts against the session's bound beside the
// facts; when it does not fit, it is dropped and the process kept.
import "../../../shared/quiet-warnings.js";
import { guard } from "../../kept-input.js";
import { prepareDependencyParser } from "./dependency-facts.js";
import { analyzeScopedOnly } from "./index-phases.js";
import type { ResidentMessage, ResidentRequest } from "./resident.js";
import type { KeptSetup, PerFileResults } from "./index-input.js";

type Record = { path: string; module: string; result: unknown };
let kept = new Map<string, Record>();
// Each kept record's analysis input and identities (index-phases.ts),
// dropped with the record.
const perFile: PerFileResults = new WeakMap();
// The resolver setup kept from one run to the next (index-phases.ts).
const keptSetup: KeptSetup = {};
// Each kept stored-link cache's serialized size (index-phases.ts `stored`),
// in the unit the facts are counted in, measured once per cache value.
const cacheSizes = new WeakMap<object, number>();
// Once its cache did not fit, this process keeps none: each run makes the
// one it reads, as a run without a kept process does.
let cacheDropped = false;
const ready = prepareDependencyParser();
const send = (message: ResidentMessage) => process.send!(message);
// Its parent gone (ended in any way), it has nothing more to do.
process.on("disconnect", () => process.exit(0));

/**
 * The kept records' stored-link cache, counted, and dropped (for this
 * process's life) when it is above the room the facts leave in the bound.
 */
function keepCache(room: number): { cacheBytes: number; dropped: boolean } {
  const entries = [...kept.values()].map((record) =>
    perFile.get(record.result as object),
  );
  let cacheBytes = 0;
  if (!cacheDropped)
    for (const entry of entries) {
      const stored = entry?.stored;
      if (!stored) continue;
      let size = cacheSizes.get(stored);
      if (size === undefined) {
        size = Buffer.byteLength(JSON.stringify(stored));
        cacheSizes.set(stored, size);
      }
      cacheBytes += size;
    }
  const dropped = !cacheDropped && cacheBytes > room;
  if (dropped) cacheDropped = true;
  if (cacheDropped) for (const entry of entries) if (entry) delete entry.stored;
  return { cacheBytes, dropped };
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
    keptSetup,
  });
}

process.on("message", (message: { kind: "run"; request: ResidentRequest }) => {
  void ready
    .then(() => {
      const result = run(message.request);
      send({ kind: "done", result, ...keepCache(message.request.cacheRoom) });
    })
    .catch((error: unknown) =>
      send({
        kind: "error",
        message: error instanceof Error ? error.message : String(error),
      }),
    );
});
