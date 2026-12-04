// SPDX-License-Identifier: MIT
// Studio's draft recovery: the recovery store, its current view, saved drafts
// with project-relative paths, and the run history it retains.
import { sharedProjectPath } from "../storage/paths.js";
import { StudioError } from "./errors.js";
import type { StudioEvent, StudioRun } from "./protocol.js";
import type { RecoveryStore, RecoveryView } from "./recovery.js";
import type { ProjectFiles } from "./service-files.js";

type DraftWithPath = Record<string, unknown> & { path: string };
const isDraftWithPath = (value: unknown): value is DraftWithPath =>
  !!value &&
  typeof value === "object" &&
  typeof (value as { path?: unknown }).path === "string";

/** What recovery borrows from the Studio service that owns it. */
export interface StudioRecoveryHost {
  isClosed(): boolean;
  emit(event: StudioEvent): void;
}

export class StudioRecovery {
  private store: RecoveryStore | null = null;
  private current: RecoveryView = {
    revision: 0,
    drafts: [],
    context: null,
    enabled: false,
    error: null,
  };
  constructor(
    private readonly files: ProjectFiles,
    private readonly host: StudioRecoveryHost,
  ) {}
  get view(): RecoveryView {
    return this.current;
  }
  /** Opens the recovery store and returns the runs it retained. */
  async initialize(): Promise<StudioRun[]> {
    try {
      const { RecoveryStore } = await import("./recovery.js");
      this.store = await RecoveryStore.openOrCreate(this.files.root);
      const runs = this.store.runs();
      this.current = this.store.read();
      for (const draft of this.current.drafts)
        await this.files.path(draft.path, true);
      return runs;
    } catch (error) {
      this.current = {
        ...this.current,
        enabled: false,
        error: `Recovery unavailable: ${String(error)}. Your source files are unchanged.`,
      };
      this.store?.close();
      this.store = null;
      return [];
    }
  }
  read() {
    if (!this.store)
      throw new StudioError(
        503,
        this.current.error ?? "Recovery is unavailable",
      );
    return this.store.read();
  }
  async save(
    expectedRevision: number,
    value: unknown,
    owner: string | null = null,
  ) {
    if (this.host.isClosed()) throw new StudioError(503, "Studio is closing");
    let output: RecoveryView | undefined;
    await this.files.serialize(async () => {
      if (!this.store)
        throw new StudioError(
          503,
          this.current.error ?? "Recovery is unavailable",
        );
      if (
        !value ||
        typeof value !== "object" ||
        !("drafts" in value) ||
        !Array.isArray(value.drafts)
      )
        throw new StudioError(400, "Invalid draft recovery");
      const drafts: DraftWithPath[] = [];
      for (const draft of value.drafts as unknown[]) {
        if (!isDraftWithPath(draft))
          throw new StudioError(400, "Invalid draft path");
        await this.files.path(draft.path, true);
        drafts.push(draft);
      }
      try {
        const normalized: Record<string, unknown> = {
          ...value,
          drafts: drafts.map((draft) => ({
            ...draft,
            path: sharedProjectPath(this.files.root, draft.path),
          })),
        };
        if (
          "context" in value &&
          value.context &&
          typeof value.context === "object" &&
          "file" in value.context &&
          typeof value.context.file === "string"
        )
          normalized.context = {
            ...value.context,
            file: sharedProjectPath(this.files.root, value.context.file),
          };
        this.current = this.store.save(expectedRevision, normalized);
        output = this.current;
        this.host.emit({
          kind: "recovery",
          revision: this.current.revision,
          owner,
        });
      } catch (error) {
        throw new StudioError(
          error instanceof Error && error.name === "RecoveryConflict"
            ? 409
            : 400,
          String(error),
        );
      }
    });
    return output!;
  }
  persistRun(run: StudioRun) {
    if (!this.store) return;
    try {
      this.store.saveRun(run);
    } catch (error) {
      run.persistenceError = `Run history could not be saved: ${String(error)}`;
      this.current = { ...this.current, error: run.persistenceError };
    }
  }
  close(): void {
    this.store?.close();
    this.store = null;
  }
}
