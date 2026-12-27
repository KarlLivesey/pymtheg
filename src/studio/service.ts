// SPDX-License-Identifier: MIT
// The Studio service: one project as Studio's server, the MCP server and the
// tests hold it open. It is the workspace (files, recovery, events, runs) with
// the project's designs, source contracts and imports beside it, and it closes
// them in order. What is asked of the designs is asked of `architecture`,
// `sources` or `imports`, not of the service.
import { randomUUID } from "node:crypto";
import {
  closeOutputRegistry,
  type OutputRegistry,
} from "../contracts/registry.js";
import type { ProjectTrust } from "../shared/config.js";
import { ArchitectureConflict } from "../architecture/import-merge.js";
import { StudioError } from "./errors.js";
import type { ArchitectureAccess } from "../architecture/access.js";
import * as queries from "./service-architecture-queries.js";
import type { ArchitectureImports } from "../architecture/imports.js";
import {
  type PlanEditTarget,
  type PlanItemSave,
  savePlanItem as savePlanItemRecord,
} from "../architecture/plan-item.js";
import type { SourceCatalogues } from "./service-source-catalogue.js";
import type { StudioWorkspace } from "./service-workspace.js";
import * as sourceCatalogues from "./service-source-catalogue.js";
import { closePlanReader } from "./plan-reader.js";
import * as architectureImports from "../architecture/imports.js";
import { exportArchitectureHistory as exportHistory } from "../architecture/history-file.js";
import * as architectureAccess from "../architecture/access.js";
import * as studioWorkspace from "./service-workspace.js";
import * as studioRunner from "./service-runs.js";
import { closeDesignKnowledge } from "./design-known.js";
import * as projectFiles from "./service-files.js";
import * as studioRecovery from "./service-recovery.js";
import {
  adoptStoreDraft,
  claimStoreDraft,
  saveStoreDraft,
} from "../architecture/store.js";
export { StudioError };
export * from "./service-workspace.js";
export interface StudioService extends StudioWorkspace {
  /** MCP and link commands: initialise an uninitialised project (as
   * `pymtheg init` would) before the first architecture write. */
  initializeOnFirstWrite: boolean;
  /**
   * D22: the trust answer the first write's initialisation records, set by
   * a caller for one write (an MCP write or a requirement link), so a
   * project is initialised only once that write proceeds.
   */
  firstWriteTrust: ProjectTrust | undefined;
  closing: Promise<void> | null;
  /** This Studio as the writer of its tabs' recovery drafts. */
  readonly draftWriter: { pid: number; instance: string };
  readonly sources: SourceCatalogues;
  readonly architecture: ArchitectureAccess;
  readonly imports: ArchitectureImports;
}
export function createStudioService(
  root: string,
  initialFile: string | null = null,
  outputRegistry?: OutputRegistry,
): StudioService {
  const workspace = studioWorkspace.createStudioWorkspace(
    root,
    initialFile,
    outputRegistry,
  );
  const isClosed = () => service.closed;
  const architecture = architectureAccess.createArchitectureAccess(root, {
    isClosed,
    firstWrite: () => ({
      initialize: service.initializeOnFirstWrite,
      trust: service.firstWriteTrust,
    }),
  });
  // The workspace record itself gains the service fields, so the closures
  // its collaborators hold see one record.
  const service: StudioService = Object.assign(workspace, {
    initializeOnFirstWrite: false,
    firstWriteTrust: undefined,
    closing: null,
    draftWriter: { pid: process.pid, instance: randomUUID() },
    sources: sourceCatalogues.createSourceCatalogues(root, {
      isClosed,
      project: () => studioWorkspace.project(service),
      path: (name) => studioWorkspace.path(service, name),
      trackTrial: (abort, done) => trackTrial(service, abort, done),
    }),
    architecture,
    imports: architectureImports.createArchitectureImports(architecture),
  });
  openStudios.add(service.draftWriter.instance);
  return service;
}
async function trackTrial<T>(
  service: StudioService,
  abort: AbortController,
  done: Promise<T>,
) {
  const job = { abort, done };
  service.trials.add(job);
  try {
    return await done;
  } finally {
    service.trials.delete(job);
  }
}

/** The history archive Studio's "Export all history" downloads: a private
 * source's documents are left out. */
export async function exportArchitectureHistory(service: StudioService) {
  return (await exportHistory(service.architecture)).archive;
}

/** The Studio instances open in this process. */
const openStudios = new Set<string>();

/** Whether the Studio that wrote a draft still runs: an instance in this
 * process while it is open, or another process while it exists. A reused
 * process ID only keeps a draft where it is, never moves it. */
function writerRuns(writer: { pid: number; instance: string }) {
  if (writer.pid === process.pid) return openStudios.has(writer.instance);
  try {
    process.kill(writer.pid, 0);
    return true;
  } catch (error) {
    return (error as NodeJS.ErrnoException).code === "EPERM";
  }
}

/**
 * A tab's recovery draft (`key`), or the shared one of a caller that names
 * no tab. A tab with none is told of a draft another tab keeps while the
 * Studio that wrote it runs (this one or another); it never blocks the tab,
 * and moves only when the tab takes it over. A draft whose Studio has
 * stopped (left before a restart, or brought by a history import) becomes
 * the first opening tab's own, to restore or discard.
 */
export async function architectureDraft(service: StudioService, key?: string) {
  // A stopped Studio's draft is offered before a live one: it is the one a
  // fresh tab takes as its own.
  const found = await queries.architectureDraft(
    service.architecture,
    key,
    (writer) => !writer || !writerRuns(writer),
  );
  const left = "elsewhere" in found ? found.elsewhere : undefined;
  const view = offer(found);
  // A tab reading its own draft after its Studio restarted (a reload on the
  // same address) keeps it: this Studio is its writer from now on, so a
  // second tab never takes it as left behind.
  const own = "ownWriter" in found ? found.ownWriter : undefined;
  if (
    key &&
    found.draft &&
    own !== undefined &&
    own?.instance !== service.draftWriter.instance
  ) {
    const store = await architectureAccess.open(
      service.architecture,
      true,
      false,
    );
    // The claim moves the version on (a tab's take-over planned on the
    // read before it is refused); taken by another tab meanwhile, it is
    // read again.
    const claimed =
      store &&
      (await claimStoreDraft(store, key, service.draftWriter, found.version));
    if (claimed === null) return architectureDraft(service, key);
    if (claimed) return { ...view, version: claimed };
  }
  const writer = left && "writer" in left ? left.writer : undefined;
  if (!key || !left || (writer && writerRuns(writer))) return view;
  try {
    return await saveArchitectureDraft(service, view.version, null, key, {
      tab: left.tab,
      version: left.version,
    });
  } catch (error) {
    // Another tab took it over first: this one reads what is left.
    if (!(error instanceof ArchitectureConflict)) throw error;
    return offer(await queries.architectureDraft(service.architecture, key));
  }
}
/** A draft read as the API answers it: the writer stays on this side. */
function offer(found: Awaited<ReturnType<typeof queries.architectureDraft>>) {
  const left = "elsewhere" in found ? found.elsewhere : undefined;
  return left
    ? {
        version: found.version,
        draft: found.draft,
        elsewhere: { tab: left.tab, version: left.version, draft: left.draft },
      }
    : { version: found.version, draft: found.draft };
}

/** Saves a tab's recovery draft (`key`), or, with `adopt`, takes over the
 * draft another tab left. */
export async function saveArchitectureDraft(
  service: StudioService,
  version: number,
  draft: unknown,
  key?: string,
  adopt?: { tab: string; version: number },
) {
  if (service.closed) throw new StudioError(503, "Studio is closing");
  // A draft is not design text (only code links and plan versions are
  // recorded design data), so saving one starts no design write: a mark
  // left set would send every later read through the full folder load.
  const store = await architectureAccess.open(
    service.architecture,
    true,
    false,
  );
  if (service.closed) throw new StudioError(503, "Studio is closing");
  return adopt
    ? adoptStoreDraft(
        store!,
        key ?? "active",
        version,
        adopt.tab,
        adopt.version,
        service.draftWriter,
      )
    : saveStoreDraft(
        store!,
        version,
        draft,
        undefined,
        key,
        service.draftWriter,
      );
}

export async function savePlanItem(
  service: StudioService,
  revision: string,
  raw: unknown,
  label: string,
  signal: AbortSignal,
  target: PlanEditTarget | undefined,
  /** Who saves (`personInStudio` for a person at Studio's page). */
  source: string,
  /** Where a new record goes in the open version. */
  into?: PlanItemSave["into"],
) {
  return savePlanItemRecord(
    service.architecture,
    {
      revision,
      item: raw,
      label,
      source,
      target,
      into,
      sources: {
        shown: (id) => sourceCatalogues.get(service.sources, id),
        capture: (owned, targets) =>
          sourceCatalogues.captureSelection(service.sources, owned, targets),
        hashOf: async (name) =>
          (await studioWorkspace.sourceFile(service, name)).hash,
      },
    },
    signal,
  );
}

/**
 * The Studio API call whose storage failures a test simulates: the server
 * calls it through this record, and a test may replace it.
 */
export const storageHooks = {
  exportArchitectureHistory,
};

// Shutdown.
export function close(service: StudioService): Promise<void> {
  return (service.closing ??= closeResources(service));
}

async function closeResources(service: StudioService): Promise<void> {
  service.closed = true;
  openStudios.delete(service.draftWriter.instance);
  for (const job of service.implementationQueries) job.abort.abort();
  await Promise.allSettled(
    [...service.implementationQueries].map((job) => job.done),
  );
  await closeOutputRegistry(service.outputRegistry);
  for (const trial of service.trials) trial.abort.abort();
  await Promise.allSettled([...service.trials].map((job) => job.done));
  await studioRunner.stop(service.runner);
  closeDesignKnowledge(service.knowledge);
  await projectFiles.drained(service.projectFiles);
  await closePlanReader(service);
  studioRecovery.close(service.recovery);
  service.listeners.clear();
  architectureImports.clear(service.imports);
  studioRunner.clear(service.runner);
  sourceCatalogues.clear(service.sources);
  await architectureAccess.close(service.architecture);
}
