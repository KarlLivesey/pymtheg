// SPDX-License-Identifier: MIT
// The workspace session: load the project with its recovered drafts and
// context once, then follow run, recovery and disk events until unmount.
import type React from "react";
import { useEffect, useEffectEvent } from "react";
import type { ProjectView, StudioRun } from "../../src/studio/protocol";
import { mergeRun } from "../../src/studio/state";
import { api, events, project as readProject } from "./api";
import type { RunCheck } from "./app-helpers";
import type { SourceFiles } from "./useSourceFiles";
import * as bufferBase from "../../src/studio/buffer-base";

type SetState<T> = React.Dispatch<React.SetStateAction<T>>;
export type RecoveredContext = NonNullable<ProjectView["recovery"]["context"]>;

export function useWorkspaceSession({
  source,
  workspaceViewChosen,
  setRuns,
  setConnected,
  setError,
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
  setConnected: SetState<boolean>;
  setError: SetState<string>;
  setRecoveryNotice: SetState<string>;
  setSelectedRun: SetState<string>;
  setFrozen: SetState<boolean>;
  // Opens the architecture workspace for a project without source files.
  showArchitecture: () => void;
  // Restores the editor and form state saved with the recovered drafts.
  restoreContext: (context: RecoveredContext) => void;
  runCheck: RunCheck;
  observeExternal: (event: { revision: number; owner: string | null }) => void;
  // The planning store changed (in Studio, the CLI or MCP).
  observePlanning: (revision: string | null) => void;
  // The code index changed (auto-sync, or an index anywhere).
  observeCode: (revision: number) => void;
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
  const checkLoadedFile = useEffectEvent(
    (target: string) => void runCheck("check", target),
  );
  const observeRecovery = useEffectEvent(
    (event: { revision: number; owner: string | null }) =>
      observeExternal(event),
  );
  const planningChanged = useEffectEvent((revision: string | null) =>
    observePlanning(revision),
  );
  const codeChanged = useEffectEvent((revision: number) =>
    observeCode(revision),
  );
  const openArchitecture = useEffectEvent(() => showArchitecture());
  const restore = useEffectEvent((context: RecoveredContext) =>
    restoreContext(context),
  );
  useEffect(() => {
    const controller = new AbortController();
    void api("project", undefined, controller.signal)
      .then(readProject)
      .then((data) => {
        const files = [...data.files];
        const recovered = Object.fromEntries(
          files.filter((f) => f.loaded !== false).map((f) => [f.path, f.text]),
        );
        let conflicts = 0;
        for (const draft of data.recovery.drafts) {
          const index = files.findIndex((f) => f.path === draft.path);
          if (index >= 0) {
            if (draft.baseHash !== files[index]!.hash) {
              conflicts++;
              files[index] = {
                ...files[index]!,
                hash: draft.baseHash ?? files[index]!.hash,
              };
            }
          } else
            files.push({
              path: draft.path,
              text: "",
              hash: draft.baseHash ?? "",
              exists: false,
            });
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
          openArchitecture();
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
        if (context) restore(context);
        if (data.recovery.drafts.length)
          setRecoveryNotice(
            `Recovered ${data.recovery.drafts.length} unsaved file${data.recovery.drafts.length === 1 ? "" : "s"}.${conflicts ? " Files also changed on disk; review the conflict before saving." : ""}`,
          );
        setFile(initial);
        fileRef.current = initial;
        setRuns(data.runs);
        setConnected(true);
        if (
          context?.selectedRun &&
          data.runs.some((r) => r.id === context.selectedRun)
        ) {
          setSelectedRun(context.selectedRun);
          setFrozen(context.frozen ?? false);
          if (initial && context.editorMode === "blocks" && !context.frozen)
            checkLoadedFile(initial);
        } else if (initial) checkLoadedFile(initial);
      })
      .catch((e) => {
        if (!controller.signal.aborted) setError(String(e));
      });
    void events((event) => {
      setConnected(true);
      if (event.kind === "recovery") observeRecovery(event);
      else if (event.kind === "run") setRuns((old) => mergeRun(old, event.run));
      else if (event.kind === "planning") planningChanged(event.revision);
      else if (event.kind === "code") codeChanged(event.revision);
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
          old
            ? {
                ...old,
                files: [
                  event.file,
                  ...old.files.filter((f) => f.path !== event.file.path),
                ].sort((a, b) => a.path.localeCompare(b.path)),
              }
            : old,
        );
      }
    }, controller.signal).catch((e) => {
      if (!controller.signal.aborted) {
        setConnected(false);
        setError(
          "Workspace connection lost. Your editor buffers are still here. " +
            String(e),
        );
      }
    });
    return () => controller.abort();
  }, [
    bufferBases,
    pendingSaves,
    buffersRef,
    sourceFilesRef,
    fileRef,
    workspaceViewChosen,
    setProject,
    setBuffers,
    setFile,
    setRuns,
    setConnected,
    setError,
    setRecoveryNotice,
    setSelectedRun,
    setFrozen,
  ]);
}
