// SPDX-License-Identifier: MIT
// Studio's draft recovery: the recovery store, its current view, saved drafts
// with project-relative paths, and the run history it retains.
import { sharedProjectPath } from "../storage/paths.js";
import { StudioError } from "./errors.js";
import type { StudioEvent, StudioRun } from "./protocol.js";
import * as recoveryStore from "./recovery.js";
import type { RecoveryStore, RecoveryView } from "./recovery.js";
import type { ProjectFiles } from "./service-files.js";
import * as projectFiles from "./service-files.js";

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
export interface StudioRecovery {
  store: RecoveryStore | null;
  current: RecoveryView;
  readonly files: ProjectFiles;
  readonly host: StudioRecoveryHost;
}
export function createStudioRecovery(
  files: ProjectFiles,
  host: StudioRecoveryHost,
): StudioRecovery {
  return {
    store: null,
    current: {
      revision: 0,
      drafts: [],
      context: null,
      enabled: false,
      error: null,
    },
    files,
    host,
  };
}
export function recoveryView(
  recovery: StudioRecovery,
): RecoveryView {
  return recovery.current;
}

/** Opens the recovery store and returns the runs it retained. */
export async function initialize(
  recovery: StudioRecovery,
): Promise<StudioRun[]> {
  try {
    recovery.store = await recoveryStore.openRecoveryStore(recovery.files.root);
    const runs = recoveryStore.runs(recovery.store);
    recovery.current = recoveryStore.read(recovery.store);
    for (const draft of recovery.current.drafts)
      await projectFiles.resolvePath(recovery.files, draft.path, true);
    return runs;
  } catch (error) {
    recovery.current = {
      ...recovery.current,
      enabled: false,
      error: `Recovery unavailable: ${String(error)}. Your source files are unchanged.`,
    };
    if (recovery.store) recoveryStore.close(recovery.store);
    recovery.store = null;
    return [];
  }
}

export function read(recovery: StudioRecovery) {
  if (!recovery.store)
    throw new StudioError(
      503,
      recovery.current.error ?? "Recovery is unavailable",
    );
  return recoveryStore.read(recovery.store);
}

export async function save(
  recovery: StudioRecovery,
  expectedRevision: number,
  value: unknown,
  owner: string | null = null,
) {
  if (recovery.host.isClosed()) throw new StudioError(503, "Studio is closing");
  let output: RecoveryView | undefined;
  await projectFiles.serialize(recovery.files, async () => {
    if (!recovery.store)
      throw new StudioError(
        503,
        recovery.current.error ?? "Recovery is unavailable",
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
      await projectFiles.resolvePath(recovery.files, draft.path, true);
      drafts.push(draft);
    }
    try {
      const normalized: Record<string, unknown> = {
        ...value,
        drafts: drafts.map((draft) => ({
          ...draft,
          path: sharedProjectPath(recovery.files.root, draft.path),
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
          file: sharedProjectPath(recovery.files.root, value.context.file),
        };
      recovery.current = recoveryStore.save(
        recovery.store,
        expectedRevision,
        normalized,
      );
      output = recovery.current;
      recovery.host.emit({
        kind: "recovery",
        revision: recovery.current.revision,
        owner,
      });
    } catch (error) {
      throw new StudioError(
        error instanceof Error && error.name === "RecoveryConflict" ? 409 : 400,
        String(error),
      );
    }
  });
  return output!;
}

export function persistRun(recovery: StudioRecovery, run: StudioRun) {
  if (!recovery.store) return;
  try {
    recoveryStore.saveRun(recovery.store, run);
  } catch (error) {
    run.persistenceError = `Run history could not be saved: ${String(error)}`;
    recovery.current = { ...recovery.current, error: run.persistenceError };
  }
}

export function close(recovery: StudioRecovery): void {
  if (recovery.store) recoveryStore.close(recovery.store);
  recovery.store = null;
}
