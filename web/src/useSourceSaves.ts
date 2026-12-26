// SPDX-License-Identifier: MIT
// Per-file writes, acknowledgements and conflict comparisons for Studio.
import type React from "react";
import { useRef, useState } from "react";
import * as bufferBase from "../../src/studio/buffer-base";
import type { ProjectView, StudioFile } from "../../src/studio/protocol";
import { mergeSavedFile } from "../../src/studio/state";
import {
  api,
  ApiError,
  fetchSource,
  sourceFile as readSourceFile,
} from "./api";

type SetState<T> = React.Dispatch<React.SetStateAction<T>>;
type PendingSave = {
  text: string;
  expectedHash: string | null;
  writing: boolean;
  earlierSaveHash?: string;
};

function reloadWaitMessage(path: string) {
  return `Saving ${path}. Retry the reload when the save finishes.`;
}

export function useSourceSaves({
  bufferBases,
  buffersRef,
  fileRef,
  setProject,
  setError,
  setDiskConflict,
  rememberDeletedFile,
  cancelReload,
}: {
  bufferBases: bufferBase.SourceBufferBases;
  buffersRef: React.RefObject<Record<string, string>>;
  fileRef: React.RefObject<string>;
  setProject: SetState<ProjectView | null>;
  setError: SetState<string>;
  setDiskConflict: (file: StudioFile) => void;
  rememberDeletedFile: (path: string) => void;
  cancelReload: (path: string) => void;
}) {
  const [savingPaths, setSavingPaths] = useState(() => new Set<string>()),
    [lastSave, setLastSave] = useState<{ path: string; newer: boolean } | null>(
      null,
    );
  /** The files whose last save did not get there, by the number of that save:
   * a late answer to an earlier one takes nothing back. That another version
   * is on disk is no failure; it is seen from the file itself. */
  const [failures, setFailures] = useState<ReadonlyMap<string, number>>(
    new Map(),
  );
  const saveCount = useRef(0);
  const settle = (path: string, upTo = Infinity) =>
    setFailures((all) => {
      if ((all.get(path) ?? Infinity) >= upTo) return all;
      const next = new Map(all);
      next.delete(path);
      return next;
    });
  const pendingSaves = useRef(new Map<string, PendingSave>());

  function warnIfSaving(path: string) {
    if (!pendingSaves.current.has(path)) return false;
    setError(reloadWaitMessage(path));
    return true;
  }

  function acknowledgeSave(saved: StudioFile, expectedHash: string | null) {
    bufferBase.acknowledged(bufferBases, saved.path, expectedHash, saved.hash);
    // Refresh the buffer base in the UI even if the list is unchanged.
    setProject((old) =>
      old
        ? { ...old, files: mergeSavedFile(old.files, saved, expectedHash) }
        : old,
    );
  }
  async function save(target: string, diskFile: StudioFile | undefined) {
    const text = buffersRef.current[target] ?? diskFile?.text ?? "";
    const expectedHash = bufferBase.expected(
      bufferBases,
      target,
      diskFile?.exists === false ? null : (diskFile?.hash ?? null),
    );
    // Repeating the same write would conflict with our own first save.
    const current = pendingSaves.current.get(target);
    if (
      current?.writing &&
      current.expectedHash === expectedHash &&
      current.text === text
    )
      return;
    setError("");
    // A reload started against the old save base could discard a later undo.
    cancelReload(target);
    const pending: PendingSave = { text, expectedHash, writing: true };
    const number = ++saveCount.current;
    const fail = () => setFailures((all) => new Map(all).set(target, number));
    pendingSaves.current.set(target, pending);
    const isLatest = () => pendingSaves.current.get(target) === pending;
    // The write ends before any follow-up conflict comparison.
    setSavingPaths((paths) => new Set(paths).add(target));
    function finishWrite() {
      pending.writing = false;
      if (!isLatest()) return;
      setSavingPaths((paths) => {
        const remaining = new Set(paths);
        remaining.delete(target);
        return remaining;
      });
    }
    const write = () =>
      api("save", { path: target, text, expectedHash: pending.expectedHash });
    try {
      const result = await write()
        .catch((error: unknown) => {
          // Two edits can leave with the same base. Only retry against the
          // hash confirmed by our own earlier write, never a disk observation.
          const hash = pending.earlierSaveHash;
          if (
            !isLatest() ||
            hash === undefined ||
            !(error instanceof ApiError) ||
            error.status !== 409 ||
            !error.message.includes("File changed on disk") ||
            bufferBase.expected(bufferBases, target, null) !== hash
          )
            throw error;
          pending.expectedHash = hash;
          return write();
        })
        .finally(finishWrite);
      const saved = readSourceFile(result);
      acknowledgeSave(saved, pending.expectedHash);
      settle(target, number);
      const latest = pendingSaves.current.get(target);
      if (latest === pending)
        setLastSave({
          path: target,
          newer: buffersRef.current[target] !== text,
        });
      else if (
        latest?.writing &&
        latest.expectedHash === pending.expectedHash &&
        saved.hash !== pending.expectedHash &&
        saved.path === target &&
        saved.text === text
      )
        latest.earlierSaveHash = saved.hash;
    } catch (e) {
      // A newer save of this path may already have succeeded.
      if (!isLatest()) return;
      setLastSave((last) => (last?.path === target ? null : last));
      const saveError = String(e);
      const isChanged = saveError.includes("File changed on disk");
      // The comparison says it; the notice of the file keeps saying it.
      if (!isChanged) {
        fail();
        setError(saveError);
      }
      if (saveError.includes("File was deleted on disk")) {
        rememberDeletedFile(target);
        return;
      }
      if (isChanged) {
        const stillCurrent = () => fileRef.current === target && isLatest();
        try {
          // The project listing can omit the text of a file outside its preload limit.
          const latest = await fetchSource(target);
          if (latest.path === target && stillCurrent()) setDiskConflict(latest);
        } catch (error) {
          if (!stillCurrent()) return;
          fail();
          const reason = error instanceof Error ? error.message : String(error);
          setError((current) =>
            current === "" || current === reloadWaitMessage(target)
              ? `File changed on disk. Your buffer is preserved. Could not compare ${target} (${reason}). Choose Revert to saved… to try again.`
              : current,
          );
        }
      }
    } finally {
      if (isLatest()) {
        pendingSaves.current.delete(target);
        setError((current) =>
          current === reloadWaitMessage(target) ? "" : current,
        );
      }
    }
  }

  return {
    save,
    acknowledgeSave,
    pendingSaves,
    savingPaths,
    lastSave,
    failures,
    settle,
    warnIfSaving,
  };
}
