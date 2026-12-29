// SPDX-License-Identifier: MIT
import type { ArchitectureDraft } from "./draft.js";
export interface DraftSnapshot {
  version: number;
  draft: ArchitectureDraft | null;
}
/** One request in flight, one latest queued value. Conflicts block writes but
 * never discard the latest local text. No clock participates in correctness. */
export interface DraftWriter {
  /** The latest local value, kept even when a write fails. */
  value: ArchitectureDraft | null;
  version: number;
  desired: { value: ArchitectureDraft | null } | null;
  task: Promise<void> | null;
  failure: Error | null;
  write: (
    version: number,
    draft: ArchitectureDraft | null,
  ) => Promise<DraftSnapshot>;
  notify: (status: string, error: string) => void;
}
export function createDraftWriter(
  version: number,
  initial: ArchitectureDraft | null,
  write: DraftWriter["write"],
  notify: DraftWriter["notify"] = () => {},
): DraftWriter {
  return {
    value: initial,
    version,
    desired: null,
    task: null,
    failure: null,
    write,
    notify,
  };
}
export function draftPending(writer: DraftWriter) {
  return writer.task !== null;
}
export function draftBlocked(writer: DraftWriter) {
  return writer.failure !== null;
}
export function persistDraft(
  writer: DraftWriter,
  value: ArchitectureDraft | null,
) {
  writer.value = value;
  writer.desired = { value };
  if (writer.task || writer.failure) return;
  writer.notify("Saving draft…", "");
  writer.task = Promise.resolve().then(() => drain(writer));
}
async function drain(writer: DraftWriter) {
  try {
    while (writer.desired && !writer.failure) {
      const next = writer.desired;
      writer.desired = null;
      const saved = await writer.write(writer.version, next.value);
      writer.version = saved.version;
    }
    writer.notify("Draft kept", "");
  } catch (error) {
    writer.failure = error instanceof Error ? error : Error(String(error));
    writer.notify("Draft not saved", writer.failure.message);
  } finally {
    writer.task = null;
  }
}
export async function flushDraft(writer: DraftWriter) {
  await writer.task;
}
export async function clearDraft(writer: DraftWriter) {
  if (writer.failure)
    throw Error(
      "The recovery draft could not be cleared. Your local content is still available to download.",
    );
  const previous = writer.value;
  persistDraft(writer, null);
  await flushDraft(writer);
  if (writer.failure) {
    // What was written since stays.
    writer.value ??= previous;
    throw Error(
      "The recovery draft could not be cleared. Your local content is still available to download.",
    );
  }
}
/** Called only after the design transaction is confirmed committed.
 * Recovery cleanup failure cannot turn that confirmed save into a failed save.
 * Keep the local copy until a reload successfully adopts current recovery data.
 */
export async function finishCommittedDraft(
  writer: DraftWriter,
  reload: () => void,
): Promise<string | null> {
  try {
    await clearDraft(writer);
    return null;
  } catch {
    reload();
    return "The design was saved, but recovery cleanup could not be confirmed. Review the current recovery data; your saved design remains available.";
  }
}
