// SPDX-License-Identifier: MIT
// The Studio service: the API that the Studio server, MCP and link commands
// call. StudioWorkspace provides project files, recovery, events, runs and
// design editing; this class adds source contracts and architecture and
// implementation records, each kept in a service-*.ts collaborator, and owns
// closing them in order.
import {
  clearImplementationFileCatalog,
  createImplementationFileCatalog,
  implementationFilePage,
  type ImplementationFileCatalog,
} from "../implementation/files.js";
import type { SourceCatalogue } from "../architecture/source-contracts.js";
import type { SourceSelection } from "../shared/source-contracts.js";
import {
  closeOutputRegistry,
  type OutputRegistry,
} from "../contracts/registry.js";
import type { ProjectTrust } from "../shared/config.js";
import type { ImportSource } from "../architecture/import-merge.js";
import type { ArchitectureDocument } from "../architecture/schema.js";
import type { ProjectView } from "./protocol.js";
import { StudioError } from "./errors.js";
import { ArchitectureAccess } from "./service-architecture-access.js";
import * as queries from "./service-architecture-queries.js";
import * as edits from "./service-architecture-edits.js";
import { ArchitectureImports } from "./service-architecture-imports.js";
import * as implementation from "./service-implementation.js";
import { savePlanItem } from "./service-plan-item.js";
import { SourceCatalogues } from "./service-source-catalogue.js";
import { sourceContractDetail } from "./service-source-detail.js";
import { StudioWorkspace } from "./service-workspace.js";
import { saveStoreDraft } from "../architecture/store.js";
export { StudioError };
export class StudioService extends StudioWorkspace {
  /** MCP and link commands: initialise an uninitialised project (as
   * `pymtheg init` would) before the first architecture write. */
  initializeOnFirstWrite = false;
  /**
   * D22: the trust answer the first write's initialisation records, set by
   * a caller for one write (MCP's observe/link_implementation), so a
   * project is initialised only once that write proceeds.
   */
  firstWriteTrust: ProjectTrust | undefined;
  private closing: Promise<void> | null = null;
  private implementationFileCatalog: ImplementationFileCatalog | null = null;
  private readonly sources: SourceCatalogues;
  private readonly architecture: ArchitectureAccess;
  private readonly imports: ArchitectureImports;
  private readonly implementationContext: implementation.ImplementationQueryContext;
  constructor(
    root: string,
    initialFile: string | null = null,
    outputRegistry?: OutputRegistry,
  ) {
    super(root, initialFile, outputRegistry);
    const isClosed = () => this.closed;
    this.sources = new SourceCatalogues(root, {
      isClosed,
      project: () => this.project(),
      path: (name) => this.path(name),
      trackTrial: (abort, done) => this.trackTrial(abort, done),
    });
    this.architecture = new ArchitectureAccess(root, {
      isClosed,
      firstWrite: () => ({
        initialize: this.initializeOnFirstWrite,
        trust: this.firstWriteTrust,
      }),
    });
    this.imports = new ArchitectureImports(root, this.architecture);
    this.implementationContext = {
      architecture: this.architecture,
      sources: this.sources,
      isClosed,
      track: (abort, done) => this.trackQuery(abort, done),
    };
  }
  private async trackTrial<T>(abort: AbortController, done: Promise<T>) {
    const job = { abort, done };
    this.trials.add(job);
    try {
      return await done;
    } finally {
      this.trials.delete(job);
    }
  }

  // Source contracts.
  async captureSourceContracts(
    signal: AbortSignal,
    file?: string,
    selection?: { project: ProjectView; additionalFiles: string[] },
  ): Promise<SourceCatalogue> {
    return this.sources.capture(signal, file, selection);
  }
  async sourceContractPage(
    options: Parameters<SourceCatalogues["page"]>[0],
    signal: AbortSignal,
  ) {
    return this.sources.page(options, signal);
  }
  sourceSelection(snapshotId: string, targets: string[]): SourceSelection {
    return this.sources.selection(snapshotId, targets);
  }
  async sourceContractDetail(
    options: Parameters<typeof sourceContractDetail>[2],
    signal: AbortSignal,
  ) {
    return sourceContractDetail(
      this.sources,
      this.architecture,
      options,
      signal,
    );
  }

  // Architecture records and versions.
  async architectureOverview(revision?: string) {
    return queries.architectureOverview(this.architecture, revision);
  }
  async implementationVersions(
    offset?: number,
    limit?: number,
    options?: Record<string, unknown>,
  ) {
    return queries.implementationVersions(
      this.architecture,
      offset,
      limit,
      options,
    );
  }
  async branchReviewHistory(
    checkpoint: string,
    offset?: number,
    limit?: number,
  ) {
    return queries.branchReviewHistory(
      this.architecture,
      checkpoint,
      offset,
      limit,
    );
  }
  async branchWithdrawalHistory(id: string, offset?: number, limit?: number) {
    return queries.branchWithdrawalHistory(
      this.architecture,
      id,
      offset,
      limit,
    );
  }
  async reviewArchitectureBranch(
    tip: string,
    active: string,
    signal: AbortSignal,
    metadata?: { reviewer?: string; reason?: string },
  ) {
    return edits.reviewArchitectureBranch(
      this.architecture,
      tip,
      active,
      signal,
      metadata,
    );
  }
  async withdrawArchitectureReview(
    id: string,
    active: string,
    signal: AbortSignal,
    metadata?: { reviewer?: string; reason?: string },
  ) {
    return edits.withdrawArchitectureReview(
      this.architecture,
      id,
      active,
      signal,
      metadata,
    );
  }
  async candidatePlanImpact(
    catalogue: SourceCatalogue,
    files: string[],
    signal: AbortSignal,
  ) {
    return queries.candidatePlanImpact(
      this.architecture,
      catalogue,
      files,
      signal,
    );
  }
  async architectureWork(revision: string, signal?: AbortSignal) {
    return queries.architectureWork(
      this.architecture,
      this.sources,
      revision,
      signal,
    );
  }
  async architectureRecord(revision: string, id: string) {
    return queries.architectureRecord(this.architecture, revision, id);
  }
  async architectureDocument(revision: string, path: string) {
    return queries.architectureDocument(this.architecture, revision, path);
  }
  async searchArchitecture(revision: string, query: string) {
    return (await this.searchArchitecturePage(revision, query)).matches;
  }
  async searchArchitecturePage(
    revision: string,
    query: string,
    offset?: number,
    limit?: number,
  ) {
    return queries.searchArchitecturePage(
      this.architecture,
      revision,
      query,
      offset,
      limit,
    );
  }
  async exportArchitecture(revision: string) {
    return queries.exportArchitecture(this.architecture, revision);
  }
  async compareArchitecture(current: string, previous: string) {
    return queries.compareArchitecture(this.architecture, current, previous);
  }
  async exportArchitectureHistory() {
    return queries.exportArchitectureHistory(this.architecture);
  }

  // Architecture writes.
  async previewArchitectureImport(
    label: string,
    raw: Parameters<ArchitectureImports["previewArchitectureImport"]>[1],
    signal: AbortSignal,
  ) {
    return this.imports.previewArchitectureImport(label, raw, signal);
  }
  async commitPreparedArchitectureImport(token: string, signal: AbortSignal) {
    return this.imports.commitPreparedArchitectureImport(token, signal);
  }
  async importArchitecture(
    label: string,
    documents: ArchitectureDocument[],
    signal: AbortSignal,
    options?: { source: ImportSource; mode: "add" | "refresh" },
  ) {
    return this.imports.importArchitecture(label, documents, signal, options);
  }
  async importArchitectureBundle(
    label: string,
    raw: unknown,
    signal: AbortSignal,
  ) {
    return this.imports.importArchitectureBundle(label, raw, signal);
  }
  async previewArchitectureHistory(raw: unknown, signal: AbortSignal) {
    return this.imports.previewArchitectureHistory(raw, signal);
  }
  async commitArchitectureHistory(token: string, signal: AbortSignal) {
    return this.imports.commitArchitectureHistory(token, signal);
  }
  async importArchitectureHistory(raw: unknown, signal: AbortSignal) {
    return this.imports.importArchitectureHistory(raw, signal);
  }
  async editArchitectureDocument(
    revision: string,
    path: string,
    text: string,
    label: string,
    signal: AbortSignal,
    createOnly?: boolean,
  ) {
    return edits.editArchitectureDocument(
      this.architecture,
      revision,
      path,
      text,
      label,
      signal,
      createOnly,
    );
  }
  async nameArchitectureVersion(
    revision: string,
    label: string,
    signal: AbortSignal,
  ) {
    return edits.nameArchitectureVersion(
      this.architecture,
      revision,
      label,
      signal,
    );
  }
  async architectureDraft() {
    return queries.architectureDraft(this.architecture);
  }
  async saveArchitectureDraft(version: number, draft: unknown) {
    if (this.closed) throw new StudioError(503, "Studio is closing");
    const store = await this.architecture.open(true);
    if (this.closed) throw new StudioError(503, "Studio is closing");
    return saveStoreDraft(store!, version, draft);
  }
  async savePlanItem(
    revision: string,
    raw: unknown,
    label: string,
    signal: AbortSignal,
    target?: {
      document: string;
      originalId: string;
      itemIndex?: number | undefined;
    },
  ) {
    return savePlanItem(
      this.architecture,
      this.sources,
      (name) => this.sourceFile(name),
      revision,
      raw,
      label,
      signal,
      target,
    );
  }

  // Implementation records.
  async implementationFiles(raw: unknown, signal: AbortSignal) {
    if (this.closed) throw new StudioError(503, "Studio is closing");
    const abort = new AbortController(),
      combined = AbortSignal.any([signal, abort.signal]);
    this.implementationFileCatalog ??= createImplementationFileCatalog(
      this.root,
    );
    try {
      return await this.trackQuery(
        abort,
        implementationFilePage(this.implementationFileCatalog, raw, combined),
      );
    } catch (error) {
      if (combined.aborted) throw error;
      throw new StudioError(
        400,
        error instanceof Error ? error.message : String(error),
      );
    }
  }
  async implementationGraph(raw: unknown, signal?: AbortSignal) {
    return implementation.implementationGraph(
      this.implementationContext,
      raw,
      signal,
    );
  }
  async implementationComparison(raw: unknown, signal?: AbortSignal) {
    return implementation.implementationComparison(
      this.implementationContext,
      raw,
      signal,
    );
  }
  async observeImplementation(raw: unknown, signal: AbortSignal) {
    return implementation.observeImplementation(
      this.architecture,
      this.root,
      (runId) => this.runner.model(runId),
      raw,
      signal,
    );
  }
  async linkImplementation(raw: unknown, signal: AbortSignal) {
    return implementation.linkImplementation(this.architecture, raw, signal);
  }
  async unlinkImplementation(raw: unknown, signal: AbortSignal) {
    return implementation.unlinkImplementation(this.architecture, raw, signal);
  }

  // Shutdown.
  close(): Promise<void> {
    return (this.closing ??= this.closeResources());
  }
  private async closeResources(): Promise<void> {
    this.closed = true;
    for (const job of this.implementationQueries) job.abort.abort();
    await Promise.allSettled(
      [...this.implementationQueries].map((job) => job.done),
    );
    if (this.implementationFileCatalog)
      clearImplementationFileCatalog(this.implementationFileCatalog);
    await closeOutputRegistry(this.outputRegistry);
    for (const trial of this.trials) trial.abort.abort();
    await Promise.allSettled([...this.trials].map((job) => job.done));
    await this.runner.stop();
    await this.projectFiles.drained();
    this.recovery.close();
    this.listeners.clear();
    this.imports.clear();
    this.runner.clear();
    this.sources.clear();
    await this.architecture.close();
  }
}
