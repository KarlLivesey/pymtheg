// SPDX-License-Identifier: MIT
// Project source files and editor buffers: the open file, edits and their
// revision, opening, saving and reloading files, and disk conflicts.
import type React from "react";
import { useLayoutEffect, useMemo, useRef, useState } from "react";
import type { Report } from "../../src/reporting/report";
import type { Span } from "../../src/shared/identity";
import type { SourceEditPreview } from "../../src/studio/interface-data";
import type { ProjectView, StudioFile } from "../../src/studio/protocol";
import {
  isUnsavedBuffer,
  unsavedBufferEntries,
  unsavedBuffers,
} from "../../src/studio/unsaved-buffers";
import { api, ApiError, project as readProject, fetchSource } from "./api";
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
import { sameStudioFile } from "../../src/studio/state";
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
  runCheck: RunCheck;
}) {
  const [project, setProject] = useState<ProjectView | null>(null),
    [buffers, setBuffers] = useState<Record<string, string>>({}),
    [file, setFile] = useState(""),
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
  const unsavedDrafts = project
    ? unsaved.map(([path, text]) => {
        const file = sourceByPath.get(path);
        return {
          path,
          text,
          baseHash: bufferBase.expected(
            bufferBases,
            path,
            file?.exists === false ? null : (file?.hash ?? null),
          ),
        };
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
  function rememberDeletedFile(path: string) {
    const prior = currentSource(path);
    const missing = {
      ...(prior ?? { path, text: "", hash: "" }),
      exists: false,
    };
    const update = (files: typeof sourceFilesRef.current) =>
      files.map((source) => (source.path === path ? missing : source));
    sourceFilesRef.current = update(sourceFilesRef.current);
    setProject((old) => (old ? { ...old, files: update(old.files) } : old));
    setDiskConflict(missing);
    return missing;
  }
  /** The file as it is on disk now, beside a text written on another. The
   * list has it from here on, so what is said of the text follows from the
   * two; the text keeps the version it was written on. */
  function showConflict(disk: StudioFile) {
    const prior = currentSource(disk.path);
    if (prior && !bufferBases.hashes.has(disk.path))
      bufferBase.loaded(bufferBases, disk.path, prior.hash);
    bufferBase.observed(bufferBases, disk, buffersRef.current[disk.path]);
    const update = (files: typeof sourceFilesRef.current) =>
      files.map((source) => (source.path === disk.path ? disk : source));
    sourceFilesRef.current = update(sourceFilesRef.current);
    setProject((old) => (old ? { ...old, files: update(old.files) } : old));
    setDiskConflict(disk);
  }
  async function openFile(path: string, check = true, parent?: AbortSignal) {
    if (parent?.aborted) return;
    let notice = "";
    let prior = currentSource(path);
    if (prior?.exists !== false) {
      const { signal, finish } = read.start("open", path, parent);
      try {
        // A save can advance the buffer base before React commits the file
        // list. Check both so a late read cannot roll back the saved text.
        let loaded: StudioFile;
        for (let attempt = 0; ; attempt++) {
          const listed = prior?.hash;
          const base = bufferBase.expected(bufferBases, path, null);
          const result = await fetchSource(path, signal).catch((e: unknown) => {
            if (e instanceof ApiError && e.status === 404) return e;
            throw e;
          });
          if (signal.aborted) return;
          prior = currentSource(path);
          const latest = bufferBase.expected(bufferBases, path, null);
          const hash = result instanceof ApiError ? null : result.hash;
          if (
            (base === latest || hash === latest) &&
            (listed === prior?.hash || hash === prior?.hash)
          ) {
            if (result instanceof ApiError) throw result;
            loaded = result;
            break;
          }
          if (attempt)
            throw Error("The file changed again while opening. Try again.");
        }
        const buffer = buffersRef.current[path];
        const changedBuffer =
          buffer !== undefined &&
          buffer !== (prior?.loaded === false ? loaded.text : prior?.text);
        const base = bufferBase.expected(
          bufferBases,
          path,
          prior?.hash ?? null,
        );
        // Whoever typed nothing has nothing to keep, and is not asked.
        const isEdited = changedBuffer && textHash(buffer) !== base;
        if (isEdited && base !== loaded.hash) {
          // Keep the old base until the user explicitly resolves both versions.
          showConflict(loaded);
          if (!check) return false;
        } else {
          const current = sourceFilesRef.current;
          const update = (files: StudioFile[]) => {
            // A queued disk event may have changed the project since the read.
            const known =
              files === current ? prior : files.find((f) => f.path === path);
            if (!known) return [...files, loaded];
            if (sameStudioFile(known, loaded)) return files;
            return files.map((f) => (f.path === path ? loaded : f));
          };
          sourceFilesRef.current = update(current);
          setProject((old) =>
            old ? { ...old, files: update(old.files) } : old,
          );
          if (!isEdited) {
            bufferBase.loaded(bufferBases, path, loaded.hash);
            setBuffers((old) => ({ ...old, [path]: loaded.text }));
            buffersRef.current = { ...buffersRef.current, [path]: loaded.text };
            if (prior?.loaded !== false && base !== loaded.hash)
              notice = `${basename(path)} changed on disk and was read again.`;
          }
        }
      } catch (error) {
        if (signal.aborted) return;
        if (
          error instanceof ApiError &&
          error.status === 404 &&
          buffersRef.current[path] !== undefined
        ) {
          rememberDeletedFile(path);
          setError("");
          if (!check) return false;
        } else {
          setError(`Could not open ${path}. ${String(error)}`);
          return;
        }
      } finally {
        finish();
      }
    }
    selectFile(path);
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
  function jump(span: Span) {
    const path = relative(span.file);
    navigateToFile(path);
    const original =
      span.file === sourcePath
        ? checkedText
        : snapshotFiles?.find((s) => s.file === span.file)?.text;
    setFrozen(original !== buffersRef.current[path]);
    setRange({ start: span.start, end: span.end, finding: span });
  }
  const saves = useSourceSaves({
    bufferBases,
    buffersRef,
    fileRef,
    setProject,
    setError,
    setDiskConflict: showConflict,
    rememberDeletedFile,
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
    const original = sourceByPath.get(target);
    const unsaved = () => isUnsavedBuffer(buffersRef.current[target], original);
    try {
      // Comparing a draft needs only this file. If the edit is undone
      // during the read, continue with the normal project refresh.
      if (unsaved()) {
        const disk = await fetchSource(target, signal).catch((e: unknown) => {
          if (e instanceof ApiError && e.status === 404) return null;
          throw e;
        });
        if (signal.aborted || target !== fileRef.current) return;
        if (unsaved()) {
          if (!disk) rememberDeletedFile(target);
          else if (disk.path === target) showConflict(disk);
          else throw Error(`Could not confirm the disk path for ${target}.`);
          return;
        }
      }
      const data = readProject(await api("project", undefined, signal));
      if (signal.aborted) return;
      const files = new Map(data.files.map((entry) => [entry.path, entry]));
      let fresh = files.get(target);
      if (!fresh)
        throw Error("File no longer exists on disk; your buffer is preserved.");
      if (fresh.loaded === false) fresh = await fetchSource(target, signal);
      if (signal.aborted || target !== fileRef.current) return;
      if (unsaved()) {
        showConflict(fresh);
        return;
      }
      bufferBase.loaded(bufferBases, target, fresh.hash);
      saves.settle(target);
      files.set(target, fresh);
      for (const source of sourceFilesRef.current) {
        if (!Object.hasOwn(buffersRef.current, source.path)) continue;
        const listed = files.get(source.path);
        // Missing paths may still have drafts, including known deletions.
        if (!listed) files.set(source.path, { ...source, loaded: false });
        // A path-only listing has no new disk text. Keep the last read so
        // clearing a file stays an edit and an untouched copy stays clean.
        else if (listed.loaded === false && source.exists !== false)
          files.set(source.path, source);
      }
      setProject({ ...data, files: [...files.values()] });
      edit(fresh.text);
      setNotice("Reloaded " + basename(target));
      void runCheck("check", target);
    } catch (e) {
      if (signal.aborted) return;
      setError(String(e));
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
    const sourceFile = { path: saved.path, text: saved.text, hash: saved.hash };
    bufferBase.loaded(bufferBases, sourceFile.path, sourceFile.hash);
    setProject((old) =>
      old
        ? {
            ...old,
            files: [
              ...old.files.filter((f) => f.path !== sourceFile.path),
              sourceFile,
            ].sort((a, b) => a.path.localeCompare(b.path)),
          }
        : old,
    );
    setBuffers((old) => ({ ...old, [path]: source }));
    buffersRef.current = { ...buffersRef.current, [path]: source };
    selectFile(path);
    return source;
  }
  // Replace the buffer with the disk version of a conflicting file.
  function takeDiskVersion(disk: StudioFile) {
    bufferBase.loaded(bufferBases, disk.path, disk.hash);
    saves.settle(disk.path);
    setProject((p) =>
      p
        ? {
            ...p,
            files: p.files.map((f) => (f.path === disk.path ? disk : f)),
          }
        : p,
    );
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
    rememberDeletedFile,
    openFile,
    selectFile,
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
