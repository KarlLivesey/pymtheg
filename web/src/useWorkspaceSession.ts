// SPDX-License-Identifier: MIT
// The workspace session: load the project with its recovered drafts and
// context once, then follow run, recovery and disk events until unmount.
import { useState } from "react";
import type React from "react";
import type { ProjectView, StudioRun } from "../../src/studio/protocol";
import { mergeRun, mergeSavedFile } from "../../src/studio/state";
import { useWorkspaceConnection } from "./useWorkspaceConnection";
import type { RunCheck } from "./app-helpers";
import type { SourceFiles } from "./useSourceFiles";
import * as bufferBase from "../../src/studio/buffer-base";

type SetState<T> = React.Dispatch<React.SetStateAction<T>>;
export type RecoveredContext = NonNullable<ProjectView["recovery"]["context"]>;

export function useWorkspaceSession({
  source,
  workspaceViewChosen,
  setRuns,
  setRecoveryNotice,
  setSelectedRun,
  setFrozen,
  showArchitecture,
  restoreContext,
  runCheck,
  observeExternal,
  observePlanning,
  observeCode,
}: {
  source: SourceFiles;
  workspaceViewChosen: React.RefObject<boolean>;
  setRuns: SetState<StudioRun[]>;
  setRecoveryNotice: SetState<string>;
  setSelectedRun: SetState<string>;
  setFrozen: SetState<boolean>;
  // Opens the architecture workspace for a project without source files.
  showArchitecture: () => void;
  // Restores the editor and form state saved with the recovered drafts.
  restoreContext: (context: RecoveredContext) => void;
  runCheck: RunCheck;
  observeExternal: (event: { revision: number; owner?: string | null }) => void;
  // The planning store changed (in Studio, the CLI or MCP).
  observePlanning: (revision: string | null) => void;
  // The code index changed (auto-sync, or an index anywhere).
  observeCode: (completedRevision?: number) => void;
}) {
  const {
    bufferBases,
    pendingSaves,
    buffersRef,
    sourceFilesRef,
    fileRef,
    setProject,
    setBuffers,
    setFile,
  } = source;
  // Code indexing changes graph links, but not the records a search can
  // match. A reconnect may have missed a planning event.
  const [recordChanges, setRecordChanges] = useState(0);
  const connection = useWorkspaceConnection(
    (data) => {
      const files = [...data.files];
      const recovered = Object.fromEntries(
        files.filter((f) => f.loaded !== false).map((f) => [f.path, f.text]),
      );
      // Find the first disk entry for each draft in one pass. Only keep
      // positions for drafts, even when the project lists thousands of files.
      const positions = new Map<string, number>();
      for (const draft of data.recovery.drafts) positions.set(draft.path, -1);
      let remaining = positions.size;
      for (let i = 0; remaining && i < files.length; i++) {
        const path = files[i]!.path;
        if (positions.get(path) !== -1) continue;
        positions.set(path, i);
        remaining--;
      }
      let conflicts = 0;
      for (const draft of data.recovery.drafts) {
        const index = positions.get(draft.path)!;
        if (index >= 0) {
          if (draft.baseHash !== files[index]!.hash) {
            conflicts++;
            files[index] = {
              ...files[index]!,
              hash: draft.baseHash ?? files[index]!.hash,
            };
          }
        } else {
          positions.set(draft.path, files.length);
          files.push({
            path: draft.path,
            text: "",
            hash: draft.baseHash ?? "",
            exists: false,
          });
        }
        recovered[draft.path] = draft.text;
      }
      for (const source of files)
        bufferBase.loaded(
          bufferBases,
          source.path,
          source.exists === false ? null : source.hash,
        );
      for (const draft of data.recovery.drafts)
        bufferBase.loaded(bufferBases, draft.path, draft.baseHash);
      sourceFilesRef.current = files;
      setProject({ ...data, files });
      if (
        !workspaceViewChosen.current &&
        !files.length &&
        data.architectureAvailable
      )
        showArchitecture();
      setBuffers(recovered);
      buffersRef.current = recovered;
      const context = data.recovery.context;
      const initial =
        (context?.file && files.some((f) => f.path === context.file)
          ? context.file
          : null) ??
        (data.defaultFile &&
        files.some((f) => f.path === data.defaultFile && f.loaded !== false)
          ? data.defaultFile
          : null) ??
        files.find((f) => f.loaded !== false)?.path ??
        "";
      if (context) restoreContext(context);
      if (data.recovery.drafts.length)
        setRecoveryNotice(
          `Recovered ${data.recovery.drafts.length} unsaved file${data.recovery.drafts.length === 1 ? "" : "s"}.${conflicts ? " Files also changed on disk; review the conflict before saving." : ""}`,
        );
      setFile(initial);
      fileRef.current = initial;
      setRuns(data.runs);
      if (
        context?.selectedRun &&
        data.runs.some((r) => r.id === context.selectedRun)
      ) {
        setSelectedRun(context.selectedRun);
        setFrozen(context.frozen ?? false);
        if (initial && context.editorMode === "blocks" && !context.frozen)
          void runCheck("check", initial);
      } else if (initial) void runCheck("check", initial);
    },
    (data) => {
      // Refresh disk evidence without restoring drafts, changing the active
      // file or replacing the base of a different, unsaved buffer.
      const disk = data.files.filter((f) => f.loaded !== false);
      for (const file of disk)
        bufferBase.observed(bufferBases, file, buffersRef.current[file.path]);
      setProject((old) => {
        if (!old) return old;
        const files = new Map(old.files.map((file) => [file.path, file]));
        for (const file of disk) files.set(file.path, file);
        return {
          ...old,
          known: data.known,
          files: [...files.values()].sort((a, b) =>
            a.path.localeCompare(b.path),
          ),
        };
      });
      setRuns((old) => data.runs.reduceRight(mergeRun, old));
      observeExternal({ revision: data.recovery.revision });
      setRecordChanges((count) => count + 1);
      observeCode();
    },
    (event) => {
      if (event.kind === "recovery") observeExternal(event);
      else if (event.kind === "run") setRuns((old) => mergeRun(old, event.run));
      else if (event.kind === "planning") {
        setRecordChanges((count) => count + 1);
        observePlanning(event.revision);
      } else if (event.kind === "code")
        observeCode(event.unfinished ? undefined : event.revision);
      else if (event.kind === "designs")
        setProject((old) => (old ? { ...old, known: event.known } : old));
      else {
        const pending = pendingSaves.current.get(event.file.path);
        if (pending?.text === event.file.text)
          bufferBase.acknowledged(
            bufferBases,
            event.file.path,
            pending.expectedHash,
            event.file.hash,
          );
        else
          bufferBase.observed(
            bufferBases,
            event.file,
            buffersRef.current[event.file.path],
          );
        setProject((old) =>
          old ? { ...old, files: mergeSavedFile(old.files, event.file) } : old,
        );
      }
    },
  );
  return { ...connection, recordChanges };
}
