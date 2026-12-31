// SPDX-License-Identifier: MIT
/** A folder of the code as its page shows it: what the code index says of it
 * and what the plan does, of one state of the index. */
import { stat } from "node:fs/promises";
import type {
  CodeOfFolder,
  FolderOrder,
  FolderPage,
  PlanOfFolder,
  RecordsAt,
} from "../shared/code-folder.js";
import { checkedPath } from "../graph/store-folders.js";
import { storagePath } from "../storage/local.js";
import { publishedGraph } from "./code-attention.js";
import { readCodeGraph, type CodeGraphJobs } from "./code-graph-jobs.js";
import { StudioError } from "./errors.js";
import type { FolderAsk } from "./plan-folder.js";
import { askPlan } from "./plan-reader.js";
import type { StudioService } from "./service.js";

/** How often it is read again because the index was written meanwhile. */
const attempts = 3;

const nothingRead = (dir: string): CodeOfFolder => ({
  dir,
  files: 0,
  folders: 0,
  total: 0,
  entries: [],
  notRead: 0,
  early: true,
  topmost: true,
});
const noRecords = () => ({ total: 0, counts: [] });

export async function folderPage(
  jobs: CodeGraphJobs,
  service: StudioService,
  asked: { under: string; offset: number; order: FolderOrder },
  signal: AbortSignal,
): Promise<FolderPage> {
  for (let attempt = 1; ; attempt++) {
    const before = publishedGraph(jobs.root);
    const answer = (await readCodeGraph(
      jobs,
      { op: "folder-page", ...asked },
      signal,
    )) as CodeOfFolder | { indexExists: false } | undefined;
    signal.throwIfAborted();
    const { topmost, ...code } =
      answer && "entries" in answer ? answer : nothingRead(asked.under);
    const { dir } = code;
    const entries = code.entries.map(({ id }) => id);
    const plan = await planOf(
      service,
      { dir, entries, topmost, early: code.early },
      signal,
    );
    const readAt =
      code.early && !code.files ? null : await writtenAt(jobs.root);
    if (attempt < attempts && publishedGraph(jobs.root) !== before) continue;
    const ofEntry = new Map(plan?.entries);
    return {
      ...code,
      entries: code.entries.map((entry) => ({
        ...entry,
        records: ofEntry.get(entry.id) ?? noRecords(),
      })),
      records: plan?.records ?? noRecords(),
      noCode: plan?.noCode ?? null,
      readAt,
      hasPlan: !!plan,
    };
  }
}

/** The records with code in a folder or a file, or in one declaration (`id`), a
 * page of them by name; none without a plan. */
export async function folderRecords(
  service: StudioService,
  {
    path,
    offset,
    id,
    differs = false,
  }: { path: string; offset: number; id?: string; differs?: boolean },
  signal: AbortSignal,
): Promise<RecordsAt> {
  try {
    return await askPlan(
      service,
      {
        what: "recordsAt",
        path: checkedPath(path),
        offset,
        differs,
        ...(id ? { symbol: id } : {}),
      },
      signal,
    );
  } catch (error) {
    if (error instanceof StudioError && error.status === 404)
      return { total: 0, offset: 0, items: [] };
    throw error;
  }
}

async function planOf(
  service: StudioService,
  ask: FolderAsk,
  signal: AbortSignal,
): Promise<PlanOfFolder | null> {
  try {
    return await askPlan(service, { what: "folder", ask }, signal);
  } catch (error) {
    if (error instanceof StudioError && error.status === 404) return null;
    throw error;
  }
}

/** When the code index was last written. */
async function writtenAt(root: string): Promise<string | null> {
  const path = storagePath(root, "graph");
  const times = await Promise.all(
    [path, `${path}-wal`].map((file) =>
      stat(file).then(
        // A log that is empty was only opened.
        ({ mtimeMs, size }) => (size ? mtimeMs : 0),
        () => 0,
      ),
    ),
  );
  const last = Math.max(...times);
  return last ? new Date(last).toISOString() : null;
}
