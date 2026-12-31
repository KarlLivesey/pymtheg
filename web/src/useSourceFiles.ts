// SPDX-License-Identifier: MIT
// Project source files and editor buffers: the open file, edits and their
// revision, opening, saving and reloading files, and disk conflicts.
import type React from "react";
import { useLayoutEffect, useMemo, useRef, useState } from "react";
import type { Report } from "../../src/reporting/report";
import type { Span } from "../../src/shared/identity";
import type { SourceEditPreview } from "../../src/editing/interface-data";
import type { ProjectView, StudioFile } from "../../src/studio/protocol";
import {
  isUnsavedBuffer,
  unsavedBufferEntries,
  unsavedBuffers,
} from "../../src/studio/unsaved-buffers";
import {
  api,
  fetchSource,
  goneAt,
  project as readProject,
  sourceFile as readSourceFile,
} from "./api";
import {
  absolutePath,
  basename,
  object,
  relativePath,
  type RunCheck,
  type ScenarioSettings,
  textHash,
} from "./app-helpers";
import * as bufferBase from "../../src/studio/buffer-base";
import { filesAfter, hasText } from "../../src/studio/state";
import { useSourceRead } from "./useSourceRead";
import { useSourceSaves } from "./useSourceSaves";
import type { SourceRange } from "./run-navigation";

type SetState<T> = React.Dispatch<React.SetStateAction<T>>;
export type SourceFiles = ReturnType<typeof useSourceFiles>;

export function useSourceFiles({
  frozen,
  setFrozen,
  setRange,
  setEntry,
  setSettings,
  setNotice,
  setError,
  setAppliedFocus,
  report,
  onOpen,
  runCheck,
}: {
  frozen: boolean;
  setFrozen: SetState<boolean>;
  setRange: SetState<SourceRange | null>;
  setEntry: (name: string) => void;
  setSettings: SetState<ScenarioSettings>;
  setNotice: SetState<string>;
  setError: SetState<string>;
  setAppliedFocus: (
    focus: { file: string; text: string; name?: string | undefined } | null,
  ) => void;
  report: Report | null;
  /** This file is opened, and not only a place in it gone to. */
  onOpen: (path: string) => void;
  runCheck: RunCheck;
}) {
  const [project, setProject] = useState<ProjectView | null>(null),
    [buffers, setBuffers] = useState<Record<string, string>>({}),
    [file, setFile] = useState(""),
    /** Asked for by an address, and not among the project's. */
    [missing, setMissing] = useState(""),
    [externalSnapshot, setExternalSnapshot] = useState<string | null>(null),
    [revision, setRevision] = useState(0),
    [diskConflict, setDiskConflict] = useState<StudioFile | null>(null);
  // Mutable bookkeeping kept for the life of the app; render reads it to
  // flag stale buffers.
  const [bufferBases] = useState(() => bufferBase.createSourceBufferBases());
  const revisionRef = useRef(0),
    buffersRef = useRef(buffers),
    fileRef = useRef(file),
    sourceFilesRef = useRef<StudioFile[]>([]);
  const read = useSourceRead();
  // Handlers update these eagerly; each commit realigns them with state.
  useLayoutEffect(() => {
    if (project) sourceFilesRef.current = project.files;
    buffersRef.current = buffers;
    fileRef.current = file;
  });
  const relative = (name: string) => relativePath(project?.root, name);
  const displayedFile =
    frozen && externalSnapshot !== null ? externalSnapshot : file;
  const sourcePath = absolutePath(project?.root, displayedFile);
  const snapshotFiles = report?.snapshot.files;
  const checkedText = useMemo(
    () => snapshotFiles?.find((s) => s.file === sourcePath)?.text,
    [snapshotFiles, sourcePath],
  );
  const files = project?.files;
  const sourceByPath = useMemo(
    () => new Map(files?.map((source) => [source.path, source])),
    [files],
  );
  function currentSource(path: string) {
    // An open or a disk event can replace the list while a read is pending.
    const current = sourceFilesRef.current;
    return current === files
      ? sourceByPath.get(path)
      : current.find((source) => source.path === path);
  }
  const diskFile = sourceByPath.get(file);
  const dirty = !!project && isUnsavedBuffer(buffers[file], diskFile);
  const staleBuffer =
    !!diskFile &&
    !frozen &&
    buffers[file] !== undefined &&
    bufferBase.expected(bufferBases, file, diskFile.hash) !== diskFile.hash;
  const unsaved = useMemo(
    () => unsavedBufferEntries(buffers, sourceByPath),
    [buffers, sourceByPath],
  );
  function runBuffers() {
    // An open or edit can submit a run before the next render. Only reuse
    // the file index and draft list while their inputs are still current.
    const current = buffersRef.current;
    if (sourceFilesRef.current !== files)
      return unsavedBuffers(current, sourceFilesRef.current);
    const entries =
      current === buffers
        ? unsaved
        : unsavedBufferEntries(current, sourceByPath);
    return Object.fromEntries(entries);
  }
  const unsavedPaths = useMemo(
    () => new Set(unsaved.map(([path]) => path)),
    [unsaved],
  );
  // Save acknowledgements can advance the base without replacing the buffer.
  /** Whether somebody wrote in it. A text whose file is gone has nothing on
   * disk to go by, so it is told by the version it was read as. */
  const isWritten = (path: string, text: string, hash: string | null) =>
    textHash(text) !== bufferBase.expected(bufferBases, path, hash);
  const unsavedDrafts = project
    ? unsaved.flatMap(([path, text]) => {
        const disk = sourceByPath.get(path),
          hash = disk?.exists === false ? null : (disk?.hash ?? null);
        // What is open stays, whatever became of its file.
        return path === file || isWritten(path, text, hash)
          ? [
              {
                path,
                text,
                baseHash: bufferBase.expected(bufferBases, path, hash),
              },
            ]
          : [];
      })
    : [];
  function replaceBuffer(path: string, text: string) {
    setBuffers((old) => ({ ...old, [path]: text }));
    buffersRef.current = { ...buffersRef.current, [path]: text };
    const next = revisionRef.current + 1;
    revisionRef.current = next;
    setRevision(next);
    if (path === fileRef.current && !frozen) setRange(null);
  }
  function edit(text: string) {
    if (!frozen) replaceBuffer(file, text);
  }
  /** The server saw at `seen` that this file is not there. */
  function learnGone(path: string, seen: number) {
    const { text, hash } = currentSource(path) ?? { text: "", hash: "" };
    learn([{ path, text, hash, exists: false, seen }]);
  }
  /** The same, and asks what to do with the text of it that is open. */
  function showGone(path: string, seen: number) {
    learnGone(path, seen);
    const now = currentSource(path);
    if (now?.exists === false) setDiskConflict(now);
  }
  function keep(told: readonly StudioFile[]) {
    sourceFilesRef.current = filesAfter(sourceFilesRef.current, told);
    setProject((old) =>
      old ? { ...old, files: filesAfter(old.files, told) } : old,
    );
  }
  /** Takes in what an answer or an event says of files on disk. All that is
   * said of a text (saved, unsaved, changed on disk) follows from this, the
   * text, and the version it was written on, which moves only with its own
   * save or the same text. */
  function learn(told: readonly StudioFile[], savedOver?: string | null) {
    const before = new Map(sourceFilesRef.current.map((f) => [f.path, f]));
    keep(told);
    const known = new Map(sourceFilesRef.current.map((f) => [f.path, f]));
    for (const file of told) {
      const text = buffersRef.current[file.path];
      const prior = before.get(file.path);
      if (text !== undefined && prior && !bufferBases.hashes.has(file.path))
        bufferBase.loaded(
          bufferBases,
          file.path,
          prior.exists === false ? null : prior.hash,
        );
      const now = known.get(file.path);
      // Another one is newer, or there is no text to go by.
      if (!hasText(file) || !hasText(now) || now.hash !== file.hash) continue;
      if (savedOver !== undefined)
        bufferBase.acknowledged(bufferBases, file.path, savedOver, file.hash);
      else bufferBase.observed(bufferBases, file, text);
    }
  }
  /** Somebody wrote in it what is not on disk; that it was only looked at
   * keeps no file. */
  function hasDraft(path: string) {
    const text = buffersRef.current[path];
    return (
      text !== undefined &&
      isWritten(path, text, currentSource(path)?.hash ?? null)
    );
  }
  /** What the list lacks was not there, unless it was seen later. What is open
   * stays, and what has a draft. */
  function takeList(data: ProjectView) {
    const listed = new Set(data.files.map(({ path }) => path));
    const files = sourceFilesRef.current.flatMap((source) =>
      listed.has(source.path) || source.seen > data.filesSeen
        ? [source]
        : source.path === fileRef.current || hasDraft(source.path)
          ? [{ ...source, loaded: false, seen: data.filesSeen }]
          : [],
    );
    sourceFilesRef.current = files;
    setProject({ ...data, files });
    return files;
  }
  /** Others make, rename and remove designs too: the list as it is now. */
  async function listAgain() {
    const data = readProject(await api("project"));
    learn(data.files);
    return takeList(data);
  }
  /** The newest text that is known after this answer. */
  function newestText(answer: StudioFile) {
    learn([answer]);
    const now = currentSource(answer.path);
    return hasText(now) ? now : answer;
  }
  /** Beside a text written on another version: the newest that is known. */
  function showConflict(disk: StudioFile) {
    const text = newestText(disk);
    const now = currentSource(disk.path);
    setDiskConflict(now?.exists === false ? now : text);
  }
  /** Opens the choices again for a file that is known not to be there. */
  function reviewGone(path: string) {
    setDiskConflict(currentSource(path) ?? null);
  }
  async function openFile(path: string, check = true, parent?: AbortSignal) {
    if (parent?.aborted) return;
    let notice = "";
    const { signal, finish } = read.start("open", path, parent);
    try {
      const answer = await fetchSource(path, signal);
      if (signal.aborted) return;
      const disk = newestText(answer);
      const text = buffersRef.current[path];
      const base = bufferBase.expected(bufferBases, path, disk.hash);
      if (text === undefined || text === disk.text || textHash(text) === base) {
        // Whoever typed nothing has nothing to keep, and is not asked.
        bufferBase.loaded(bufferBases, path, disk.hash);
        setBuffers((old) => ({ ...old, [path]: disk.text }));
        buffersRef.current = { ...buffersRef.current, [path]: disk.text };
        if (text !== undefined && text !== disk.text)
          notice = `${basename(path)} changed on disk and was read again.`;
      } else if (base !== disk.hash) {
        setDiskConflict(disk);
        if (!check) return false;
      }
    } catch (error) {
      if (signal.aborted) return;
      const seen = goneAt(error);
      if (seen !== undefined && hasDraft(path)) {
        // Asked once: from then on the file's own notice says it.
        if (currentSource(path)?.exists === false) learnGone(path, seen);
        else {
          showGone(path, seen);
          if (!check) return false;
        }
        setError("");
      } else if (seen !== undefined) {
        learnGone(path, seen);
        setMissing(path);
        void listAgain().catch(() => {});
        return;
      } else {
        setError(`Could not open ${path}. ${String(error)}`);
        return;
      }
    } finally {
      finish();
    }
    selectFile(path);
    onOpen(path);
    setEntry("");
    setSettings((old) => ({ ...old, scope: "{}" }));
    setRange(null);
    setFrozen(false);
    setNotice(notice);
    if (check) void runCheck("check", path);
    return true;
  }
  // A selection supersedes pending reads, even when a saved scenario
  // selects the same file with a different entry or scope.
  function selectFile(path: string) {
    read.cancel();
    setExternalSnapshot(null);
    setFile(path);
    fileRef.current = path;
    setMissing("");
  }
  function navigateToFile(path: string) {
    // An imported snapshot can name a file outside this project. Show it
    // while frozen, keeping the editor and recovery on the local buffer.
    if (!sourceByPath.has(path)) {
      read.cancel();
      setExternalSnapshot(path);
      return;
    }
    // Even a same-named entry in another file can have different inputs.
    if (path !== fileRef.current)
      setSettings((old) => ({ ...old, scope: "{}" }));
    selectFile(path);
  }
  function jump(span: Span, isAlong = false) {
    const path = relative(span.file);
    navigateToFile(path);
    const original =
      span.file === sourcePath
        ? checkedText
        : snapshotFiles?.find((s) => s.file === span.file)?.text;
    setFrozen(original !== buffersRef.current[path]);
    setRange({ start: span.start, end: span.end, finding: span, isAlong });
  }
  const saves = useSourceSaves({
    bufferBases,
    buffersRef,
    fileRef,
    learn,
    setError,
    setDiskConflict: showConflict,
    showGone,
    cancelReload: read.cancelReload,
  });
  async function save() {
    if (!project || frozen) return;
    return saves.save(file, diskFile);
  }
  async function reloadFile() {
    const target = fileRef.current;
    if (saves.warnIfSaving(target)) return;
    setError("");
    const { signal, finish } = read.start("reload", target);
    // Whoever typed nothing has nothing to keep, and is not asked.
    const hasTyped = () => {
      const text = buffersRef.current[target];
      const base = bufferBase.expected(bufferBases, target, null);
      return text !== undefined && textHash(text) !== base;
    };
    try {
      // Comparing a draft needs only this file. If the edit is undone
      // during the read, continue with the normal project refresh.
      if (hasTyped()) {
        const disk = await fetchSource(target, signal);
        if (signal.aborted || target !== fileRef.current) return;
        if (disk.path !== target)
          throw Error(`Could not confirm the disk path for ${target}.`);
        if (hasTyped()) {
          showConflict(disk);
          return;
        }
      }
      const data = readProject(await api("project", undefined, signal));
      if (signal.aborted) return;
      learn(data.files);
      // What is asked for by name is read, whatever the list says of it.
      const answer = await fetchSource(target, signal);
      if (signal.aborted || target !== fileRef.current) return;
      if (hasTyped()) {
        showConflict(answer);
        return;
      }
      const fresh = newestText(answer);
      bufferBase.loaded(bufferBases, target, fresh.hash);
      saves.settle(target);
      takeList(data);
      edit(fresh.text);
      setNotice("Reloaded " + basename(target));
      void runCheck("check", target);
    } catch (e) {
      if (signal.aborted) return;
      const seen = goneAt(e);
      if (seen === undefined) setError(String(e));
      else showGone(target, seen);
    } finally {
      finish();
    }
  }
  async function applySourcePreview(
    preview: SourceEditPreview,
    message: string,
    name?: string,
  ) {
    const baseRevision = revisionRef.current;
    if (preview.importedSources?.length) {
      await api("declaration/imports", {
        sources: preview.importedSources,
        buffers: unsavedBuffers(buffersRef.current, project?.files ?? []),
      });
      if (revisionRef.current !== baseRevision)
        throw Error(
          "The design changed while its imported types were being checked. Preview again before applying.",
        );
    }
    for (const change of preview.files) {
      const target = relative(change.file);
      const current =
        buffersRef.current[target] ?? sourceByPath.get(target)?.text;
      if (current !== change.before)
        throw Error(
          "The file " +
            target +
            " changed while this form was open. Close and resume the form to review both changes. No files were applied.",
        );
    }
    const target = relative(preview.file),
      next = { ...buffersRef.current };
    for (const change of preview.files)
      next[relative(change.file)] = change.text;
    buffersRef.current = next;
    setBuffers(next);
    navigateToFile(target);
    revisionRef.current++;
    setRevision(revisionRef.current);
    await runCheck("check", target);
    setNotice(message);
    setAppliedFocus({ file: target, text: preview.text, name });
  }
  // Format and save a new source file, then open its buffer.
  async function createSourceFile(path: string, text: string) {
    const prepared = await api("format", { file: path, text });
    if (!object(prepared) || typeof prepared.text !== "string")
      throw Error("Could not prepare the recipe source.");
    const source = prepared.text;
    const saved = await api("save", {
      path,
      text: source,
      expectedHash: null,
    });
    if (
      !object(saved) ||
      typeof saved.path !== "string" ||
      typeof saved.text !== "string" ||
      typeof saved.hash !== "string"
    )
      throw Error("The saved file response could not be read.");
    learn([readSourceFile(saved)]);
    bufferBase.loaded(bufferBases, saved.path, saved.hash);
    setBuffers((old) => ({ ...old, [path]: source }));
    buffersRef.current = { ...buffersRef.current, [path]: source };
    selectFile(path);
    return source;
  }
  // Replace the buffer with the disk version of a conflicting file.
  function takeDiskVersion(shown: StudioFile) {
    const disk = newestText(shown);
    bufferBase.loaded(bufferBases, disk.path, disk.hash);
    saves.settle(disk.path);
    // An earlier open can finish while the conflict dialog is visible.
    replaceBuffer(disk.path, disk.text);
    setDiskConflict(null);
    if (disk.path !== fileRef.current || frozen) {
      setError("");
      setNotice("Used disk version of " + disk.path);
      return;
    }
    setAppliedFocus({ file: disk.path, text: disk.text });
    void runCheck("check", disk.path);
  }
  return {
    project,
    setProject,
    buffers,
    setBuffers,
    file: displayedFile,
    sourcePath,
    checkedText,
    recoveryFile: file,
    readProgress: read.progress,
    diskFile,
    setFile,
    revision,
    setRevision,
    saving: !frozen && saves.savingPaths.has(file),
    hasFailedSave: saves.failures.has(file),
    lastSave: saves.lastSave,
    learn,
    diskConflict,
    setDiskConflict,
    bufferBases,
    pendingSaves: saves.pendingSaves,
    revisionRef,
    buffersRef,
    fileRef,
    sourceFilesRef,
    runBuffers,
    edit,
    reviewGone,
    openFile,
    selectFile,
    missing,
    setMissing,
    listAgain,
    navigateToFile,
    jump,
    acknowledgeSave: saves.acknowledgeSave,
    save,
    reloadFile,
    applySourcePreview,
    createSourceFile,
    takeDiskVersion,
    dirty,
    staleBuffer,
    unsavedDrafts,
    unsavedPaths,
  };
}
