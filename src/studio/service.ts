// SPDX-License-Identifier: MIT
// The Studio service: the API that the Studio server, MCP and link commands
// call. StudioWorkspace provides project files, recovery, events, runs and
// design editing; this class adds source contracts and architecture and
// implementation records, each kept in a service-*.ts collaborator, and owns
// closing them in order.
import { workPage } from "../architecture/work-page.js";
import { randomUUID } from "node:crypto";
import type { SourceCatalogue } from "../architecture/source-contracts.js";
import type { SourceSelection } from "../shared/source-contracts.js";
import {
  closeOutputRegistry,
  type OutputRegistry,
} from "../contracts/registry.js";
import type { ProjectTrust } from "../shared/config.js";
import {
  ArchitectureConflict,
  type ImportSource,
} from "../architecture/import-merge.js";
import type {
  ArchitectureDocument,
  ArchitectureIndex,
} from "../architecture/schema.js";
import type { ArchitectureView } from "../architecture/view.js";
import type { ProjectView } from "./protocol.js";
import type { CheckpointOptions } from "../architecture/store-content.js";
import { StudioError } from "./errors.js";
import type { ArchitectureAccess } from "../architecture/access.js";
import * as queries from "./service-architecture-queries.js";
import * as catalogues from "../architecture/catalogue-compare.js";
import * as recordModels from "../architecture/record-model.js";
import * as catalogueContracts from "../architecture/catalogue-contracts.js";
import * as records from "./service-architecture-records.js";
import { designGraphLevel } from "./design-graph.js";
import type { RecordFilters } from "./service-architecture-records.js";
import * as edits from "../architecture/edits.js";
import type { ArchitectureImports } from "../architecture/imports.js";
import {
  type PlanEditTarget,
  savePlanItem as savePlanItemRecord,
} from "../architecture/plan-item.js";
import type { SourceCatalogues } from "./service-source-catalogue.js";
import { sourceContractDetail as sourceDetail } from "./service-source-detail.js";
import type { StudioWorkspace } from "./service-workspace.js";
import * as sourceCatalogues from "./service-source-catalogue.js";
import { closePlanReader } from "./plan-reader.js";
import * as architectureImports from "../architecture/imports.js";
import { exportArchitectureHistory as exportHistory } from "../architecture/history-file.js";
import { architectureDocument as architectureDocumentOf } from "../architecture/store-document.js";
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

// Source contracts.
export async function captureSourceContracts(
  service: StudioService,
  signal: AbortSignal,
  file?: string,
  selection?: { project: ProjectView; additionalFiles: string[] },
): Promise<SourceCatalogue> {
  return sourceCatalogues.capture(service.sources, signal, file, selection);
}

export async function sourceContractPage(
  service: StudioService,
  options: Parameters<typeof sourceCatalogues.page>[1],
  signal: AbortSignal,
) {
  return sourceCatalogues.page(service.sources, options, signal);
}

export function sourceSelection(
  service: StudioService,
  snapshotId: string,
  targets: string[],
): SourceSelection {
  return sourceCatalogues.selection(service.sources, snapshotId, targets);
}

export async function sourceContractDetail(
  service: StudioService,
  options: Parameters<typeof sourceDetail>[2],
  signal: AbortSignal,
) {
  return sourceDetail(service.sources, service.architecture, options, signal);
}

// Architecture records and versions.
export async function architectureHead(service: StudioService) {
  return architectureAccess.architectureHead(service.architecture);
}

/** Paths the shared design and a private source both hold, as a write's
 * reply states them. */
export async function architecturePrivateConflicts(service: StudioService) {
  return queries.architecturePrivateConflicts(service.architecture);
}

export async function architectureView(
  service: StudioService,
  revision?: string,
) {
  return queries.architectureView(service.architecture, revision);
}
export async function architectureOverview(
  service: StudioService,
  revision?: string,
  summary = false,
  loadFolder = false,
) {
  return queries.architectureOverview(
    service.architecture,
    revision,
    summary,
    loadFolder,
  );
}

export async function architecturePlanningRecords(
  service: StudioService,
  index: ArchitectureIndex | ArchitectureView,
) {
  return queries.architecturePlanningRecords(service.architecture, index);
}

/** The design graph's top level, or one group's page (design-graph.ts). */
export async function designGraph(
  service: StudioService,
  group: string,
  offset: number,
  anchor = "",
) {
  return designGraphLevel(service.architecture, group, offset, anchor);
}

export async function architectureRecordsPage(
  service: StudioService,
  revision: string | undefined,
  codeStatuses: Record<string, string>,
  filters: RecordFilters,
) {
  return records.architectureRecordsPage(
    service.architecture,
    revision,
    codeStatuses,
    filters,
  );
}

export async function architectureRevisionPage(
  service: StudioService,
  offset?: number,
  limit?: number,
  query?: string,
) {
  return queries.architectureRevisionPage(
    service.architecture,
    offset,
    limit,
    query,
  );
}

export async function architectureBranches(
  service: StudioService,
  state: import("../architecture/store-revisions.js").BranchState,
  offset?: number,
  limit?: number,
) {
  return queries.architectureBranches(
    service.architecture,
    state,
    offset,
    limit,
  );
}

export async function branchReviewHistory(
  service: StudioService,
  checkpoint: string,
  offset?: number,
  limit?: number,
) {
  return queries.branchReviewHistory(
    service.architecture,
    checkpoint,
    offset,
    limit,
  );
}

export async function branchWithdrawalHistory(
  service: StudioService,
  id: string,
  offset?: number,
  limit?: number,
) {
  return queries.branchWithdrawalHistory(
    service.architecture,
    id,
    offset,
    limit,
  );
}

export async function reviewArchitectureBranch(
  service: StudioService,
  tip: string,
  active: string,
  signal: AbortSignal,
  metadata?: { reviewer?: string; reason?: string },
) {
  return edits.reviewArchitectureBranch(
    service.architecture,
    tip,
    active,
    signal,
    metadata,
  );
}

export async function withdrawArchitectureReview(
  service: StudioService,
  id: string,
  active: string,
  signal: AbortSignal,
  metadata?: { reviewer?: string; reason?: string },
) {
  return edits.withdrawArchitectureReview(
    service.architecture,
    id,
    active,
    signal,
    metadata,
  );
}

/** The planning records linked to what a run verified (its files, or its
 * entry in them). */
export async function verifiedRecords(
  service: StudioService,
  targets: readonly string[],
) {
  return queries.verifiedRecords(service.architecture, targets);
}
export async function candidatePlanImpact(
  service: StudioService,
  catalogue: SourceCatalogue,
  files: string[],
  signal: AbortSignal,
) {
  return queries.candidatePlanImpact(
    service.architecture,
    catalogue,
    files,
    signal,
  );
}

export async function architectureWork(
  service: StudioService,
  revision: string,
  signal?: AbortSignal,
  designLoaded = false,
) {
  return queries.architectureWork(
    service.architecture,
    service.sources,
    revision,
    signal,
    designLoaded,
  );
}
/** `architectureWork`'s issues one at a time (only `origin`'s, when given),
 * none kept: read them before the next await. */
export async function architectureWorkIssues(
  service: StudioService,
  revision: string,
  signal?: AbortSignal,
  designLoaded = false,
  origin?: "authored" | "imported",
  report?: (progress: string) => void,
) {
  return queries.architectureWorkIssues(
    service.architecture,
    service.sources,
    revision,
    signal,
    designLoaded,
    origin,
    report,
  );
}
/** One page of the work issues (only `origin`'s, when given), with every
 * kind's count and shared advice (`workPage`). */
export async function architectureWorkPage(
  service: StudioService,
  revision: string,
  page: {
    origin?: "authored" | "imported" | undefined;
    /** The first page's `key`: a later page is refused when it changed. */
    key?: string | undefined;
    offset: number;
    limit: number;
  },
  signal?: AbortSignal,
  designLoaded = false,
  report?: (progress: string) => void,
) {
  const { key, issues } = await architectureWorkIssues(
    service,
    revision,
    signal,
    designLoaded,
    page.origin,
    report,
  );
  // A later page continues the first only while the issues are made from
  // the same state: else its offsets may overlap or skip.
  if (page.key !== undefined && page.key !== key)
    throw new StudioError(
      409,
      "The work to review changed since its first page was read; read it again from the start.",
    );
  return {
    revision,
    origin: page.origin ?? null,
    key,
    ...workPage(issues, page.offset, page.limit),
  };
}

export async function architectureRecord(
  service: StudioService,
  revision: string,
  id: string,
  designLoaded = false,
) {
  return queries.architectureRecord(
    service.architecture,
    revision,
    id,
    designLoaded,
  );
}

/** A checkable model of a catalogue function record and its callees. */
export async function recordModel(
  service: StudioService,
  revision: string,
  id: string,
) {
  return recordModels.recordModel(service.architecture, revision, id);
}
/** Whether the catalogue's call edges agree with the signatures they call
 * (paged by function). */
export async function contractAgreement(
  service: StudioService,
  revision: string,
  offset: number,
  limit: number,
) {
  return catalogueContracts.catalogueContracts(
    service.architecture,
    revision,
    offset,
    limit,
  );
}
/** Two revisions of one catalogue compared by stable ID (paged). */
export async function compareCatalogues(
  service: StudioService,
  revision: string,
  from: string,
  to: string,
  offset: number,
  limit: number,
) {
  return catalogues.compareCatalogues(
    service.architecture,
    revision,
    from,
    to,
    offset,
    limit,
  );
}
/** The other revisions of a catalogue document, to compare it with. */
export async function catalogueRevisions(
  service: StudioService,
  revision: string,
  document: string,
) {
  return catalogues.catalogueRevisions(
    service.architecture,
    revision,
    document,
  );
}

export async function architectureDocument(
  service: StudioService,
  revision: string,
  path: string,
) {
  return architectureDocumentOf(service.architecture, revision, path);
}

export async function architectureAttachmentCount(
  service: StudioService,
  revision: string,
) {
  return queries.architectureAttachmentCount(service.architecture, revision);
}

export async function architectureAttachments(
  service: StudioService,
  revision: string,
) {
  return queries.architectureAttachments(service.architecture, revision);
}

export async function architectureAttachmentPage(
  service: StudioService,
  revision: string,
  path: string,
  source: string | undefined,
  byteOffset: number,
) {
  return queries.architectureAttachmentPage(
    service.architecture,
    revision,
    path,
    source,
    byteOffset,
  );
}

export async function searchArchitecture(
  service: StudioService,
  revision: string,
  query: string,
) {
  return (await searchArchitecturePage(service, revision, query)).matches;
}

export async function searchArchitecturePage(
  service: StudioService,
  revision: string,
  query: string,
  offset?: number,
  limit?: number,
) {
  return queries.searchArchitecturePage(
    service.architecture,
    revision,
    query,
    offset,
    limit,
  );
}

export async function exportArchitecture(
  service: StudioService,
  revision: string,
) {
  return queries.exportArchitecture(service.architecture, revision);
}

export async function compareArchitecture(
  service: StudioService,
  current: string,
  previous: string,
) {
  return queries.compareArchitecture(service.architecture, current, previous);
}

/** The history archive Studio's "Export all history" downloads: a private
 * source's documents are left out. */
export async function exportArchitectureHistory(service: StudioService) {
  return (await exportHistory(service.architecture)).archive;
}

// Architecture writes.
export async function previewArchitectureImport(
  service: StudioService,
  label: string,
  raw: Parameters<typeof architectureImports.previewArchitectureImport>[2],
  signal: AbortSignal,
) {
  return architectureImports.previewArchitectureImport(
    service.imports,
    label,
    raw,
    signal,
  );
}

export async function commitPreparedArchitectureImport(
  service: StudioService,
  token: string,
  signal: AbortSignal,
) {
  return architectureImports.commitPreparedArchitectureImport(
    service.imports,
    token,
    signal,
  );
}

export async function importArchitecture(
  service: StudioService,
  label: string,
  documents: ArchitectureDocument[],
  signal: AbortSignal,
  options?: { source: ImportSource; mode: "add" | "refresh" },
) {
  return architectureImports.importArchitecture(
    service.architecture,
    label,
    documents,
    signal,
    options,
  );
}

export async function importArchitectureBundle(
  service: StudioService,
  label: string,
  raw: unknown,
  signal: AbortSignal,
) {
  return architectureImports.importArchitectureBundle(
    service.architecture,
    label,
    raw,
    signal,
  );
}

export async function previewArchitectureHistory(
  service: StudioService,
  raw: unknown,
  signal: AbortSignal,
) {
  return architectureImports.previewArchitectureHistory(
    service.imports,
    raw,
    signal,
  );
}

export async function commitArchitectureHistory(
  service: StudioService,
  token: string,
  signal: AbortSignal,
) {
  return architectureImports.commitArchitectureHistory(
    service.imports,
    token,
    signal,
  );
}

export async function importArchitectureHistory(
  service: StudioService,
  raw: unknown,
  signal: AbortSignal,
) {
  return architectureImports.importArchitectureHistory(
    service.architecture,
    raw,
    signal,
  );
}

export async function editArchitectureDocument(
  service: StudioService,
  revision: string,
  path: string,
  text: string,
  label: string,
  signal: AbortSignal,
  createOnly: boolean,
  inTransaction: CheckpointOptions["inTransaction"],
  source: string,
  related?: edits.RelatedEdit,
) {
  return edits.editArchitectureDocument(
    service.architecture,
    revision,
    path,
    text,
    label,
    signal,
    createOnly,
    inTransaction,
    source,
    related,
  );
}

export async function restoreArchitectureRevision(
  service: StudioService,
  checkpoint: string,
  signal: AbortSignal,
  source: string,
) {
  return edits.restoreArchitectureRevision(
    service.architecture,
    checkpoint,
    signal,
    source,
  );
}

export async function nameArchitectureVersion(
  service: StudioService,
  revision: string,
  label: string,
  signal: AbortSignal,
) {
  return edits.nameArchitectureVersion(
    service.architecture,
    revision,
    label,
    signal,
  );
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
) {
  return savePlanItemRecord(
    service.architecture,
    {
      revision,
      item: raw,
      label,
      source,
      target,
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
