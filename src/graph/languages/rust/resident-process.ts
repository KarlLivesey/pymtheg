// SPDX-License-Identifier: MIT
// The scoped Rust analysis run in a child process kept between the runs of
// an index session (resident.ts). It keeps every input file's decoded
// facts, by path, as the run's read gave them: a later run sends only the
// facts of the paths that changed since that read, and decodes only those.
// A process of its own, so ending it gives its memory back to the system
// (a worker thread's heap pages would stay in the session's process).
import "../../../shared/quiet-warnings.js";
import { guard } from "../../kept-input.js";
import { prepareDependencyParser } from "./dependency-facts.js";
import { rustPhases } from "./index-phases.js";
import type { ResidentMessage, ResidentRequest } from "./resident.js";

type Record = { path: string; module: string; result: unknown };
let kept = new Map<string, Record>();
const ready = prepareDependencyParser();
const send = (message: ResidentMessage) => process.send!(message);
// Its parent gone (ended in any way), it has nothing more to do.
process.on("disconnect", () => process.exit(0));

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
  return rustPhases.analyzeScoped({
    ...rest,
    files: [...rest.files, ...records.values()] as typeof rest.files,
  });
}

process.on("message", (message: { kind: "run"; request: ResidentRequest }) => {
  void ready
    .then(() => send({ kind: "done", result: run(message.request) }))
    .catch((error: unknown) =>
      send({
        kind: "error",
        message: error instanceof Error ? error.message : String(error),
      }),
    );
});
