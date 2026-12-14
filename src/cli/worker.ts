// SPDX-License-Identifier: MIT
// First: the same narrow warning filter as the CLI entry (a worker has its own process).
import "./quiet-warnings.js";
import { parentPort } from "node:worker_threads";
import { workerJob } from "../shared/worker-job.js";
import { analyseFile } from "../analysis/index.js";
import { sourceCatalogue } from "../architecture/source-contracts.js";
try {
  const {
    file,
    buffers,
    root,
    projectWide,
    related,
    sourcePolicy,
    additionalEntries,
    sourceContracts,
    machineCheck,
  } = await workerJob<{
    file: string;
    buffers?: Record<string, string>;
    root?: string;
    projectWide?: boolean;
    related?: boolean;
    sourcePolicy?: import("../shared/source-policy.js").SourcePolicy;
    additionalEntries?: string[];
    sourceContracts?: boolean;
    machineCheck?: import("../semantic/core.js").MachineCheck;
  }>();
  const options = {
    ...(machineCheck ? { machineCheck } : {}),
    ...(additionalEntries ? { additionalEntries } : {}),
    ...(projectWide ? { projectWide } : {}),
    ...(related ? { related } : {}),
    ...(sourcePolicy ? { sourcePolicy } : {}),
    ...(buffers ? { buffers } : {}),
    ...(root ? { root } : {}),
  };
  const r = analyseFile(
    file,
    (message) => parentPort!.postMessage(message),
    options,
  );
  const catalogue = sourceContracts ? sourceCatalogue(r.ir, root!) : undefined;
  parentPort!.postMessage({
    kind: "done",
    value: { ...r, sourceCatalogue: catalogue },
  });
} catch (e) {
  parentPort!.postMessage({ kind: "failed", value: String(e) });
}
