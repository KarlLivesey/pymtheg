// SPDX-License-Identifier: MIT
/** A file of the code as its page shows it: its text, and whether the file is
 * still that; then its declarations with what the plan has there. */
import { createHash } from "node:crypto";
import { createReadStream } from "node:fs";
import { join } from "node:path";
import { pipeline } from "node:stream/promises";
import type {
  CodeOfFile,
  FileText,
  NamesOfFile,
  PlanOfFile,
} from "../shared/code-file.js";
import { publishedGraph } from "./code-attention.js";
import { readCodeGraph, type CodeGraphJobs } from "./code-graph-jobs.js";
import { StudioError } from "./errors.js";
import { askPlan } from "./plan-reader.js";
import type { StudioService } from "./service.js";

/** How often it is read again because the index was written meanwhile. */
const attempts = 3;

type Unread = { indexExists: false } | undefined;

export async function fileText(
  jobs: CodeGraphJobs,
  path: string,
  signal: AbortSignal,
): Promise<FileText> {
  const kept = (await readCodeGraph(
    jobs,
    { op: "file-text", path },
    signal,
  )) as Omit<FileText, "now"> | Unread;
  signal.throwIfAborted();
  if (!kept || !("text" in kept))
    return { path, text: null, hash: "", fault: null, now: "gone" };
  return {
    ...kept,
    now: await isStill(join(jobs.root, kept.path), kept.hash, signal),
  };
}
/** Whether a file has the bytes it was indexed with. */
async function isStill(
  file: string,
  hash: string,
  signal: AbortSignal,
): Promise<FileText["now"]> {
  const digest = createHash("sha256");
  try {
    await pipeline(createReadStream(file), digest, { signal });
  } catch {
    signal.throwIfAborted();
    return "gone";
  }
  return digest.digest("hex") === hash ? "same" : "changed";
}

export async function fileNames(
  jobs: CodeGraphJobs,
  service: StudioService,
  path: string,
  signal: AbortSignal,
): Promise<NamesOfFile> {
  for (let attempt = 1; ; attempt++) {
    const before = publishedGraph(jobs.root);
    const answer = (await readCodeGraph(
      jobs,
      { op: "file-names", path },
      signal,
    )) as CodeOfFile | Unread;
    signal.throwIfAborted();
    const code: CodeOfFile =
      answer && "names" in answer
        ? answer
        : {
            path,
            hash: "",
            early: true,
            names: [],
            usedBy: [],
            usedByTotal: 0,
            tests: 0,
          };
    // Before a first index is finished it is not known where code is.
    const plan = code.early ? null : await planOf(service, code.path, signal);
    if (attempt < attempts && publishedGraph(jobs.root) !== before) continue;
    const ofName = new Map(plan?.names);
    return {
      ...code,
      hasPlan: !!plan,
      records: plan?.records ?? { total: 0, counts: [] },
      names: code.names.map((name) => {
        const records = ofName.get(name.id);
        return records ? { ...name, records } : name;
      }),
    };
  }
}
async function planOf(
  service: StudioService,
  path: string,
  signal: AbortSignal,
): Promise<PlanOfFile | null> {
  try {
    return await askPlan(service, { what: "file", path }, signal);
  } catch (error) {
    if (error instanceof StudioError && error.status === 404) return null;
    throw error;
  }
}
