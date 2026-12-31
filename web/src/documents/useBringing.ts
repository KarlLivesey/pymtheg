// SPDX-License-Identifier: MIT
// Bringing documents: the files that were chosen, what was read of them, what
// adding them would do, and adding them. What is new, the same or changed is
// judged by the import itself (src/architecture/import-merge.ts).
import { useEffect, useEffectEvent, useMemo, useRef, useState } from "react";
import { z } from "zod";
import {
  importPreviewSchema,
  type importConflictSchema,
  type importResolutionSchema,
} from "../../../src/architecture/schema";
import { api, ApiError, apiJson } from "../api";
import { tellDone } from "../ui/undo";
import { useChanged } from "../useChanged";
import { answerFor, type Said } from "./answers";
import { addedWords, addWords, countsOf } from "./bringing";
import {
  folderOf,
  noPatterns,
  readFiles,
  type Read,
  type Source,
} from "./read-files";

export type Conflict = z.infer<typeof importConflictSchema>;
type Resolution = z.infer<typeof importResolutionSchema>;
export type Choice = Resolution["choice"];
export type Preview = z.infer<typeof importPreviewSchema>;

const count = z.number().int().nonnegative();
const digest = z.string().regex(/^[a-f0-9]{64}$/);
const archiveSchema = z.object({
  token: z.string(),
  revisions: count,
  activeDocuments: count,
  active: digest,
  contentHash: digest,
  verificationRuns: count,
  versions: count,
  codeLinks: count,
  hasDraft: z.boolean(),
  keepsCurrent: z.boolean(),
});
export type Archive = z.infer<typeof archiveSchema>;

export function useBringing({
  sources,
  setBusy,
  load,
  refreshDraft,
  onAdded,
  revision,
}: {
  sources: Source[];
  setBusy: (busy: boolean) => void;
  /** Reads the plan again. It says itself where that fails. */
  load: () => Promise<unknown>;
  refreshDraft: () => void;
  /** They are added, and the form is closed. */
  onAdded: () => void;
  /** The plan as it is now: with another one all is read anew. */
  revision: string | null | undefined;
}) {
  const [isOpen, setIsOpen] = useState(false);
  const [files, setFiles] = useState<File[]>([]);
  const [isFolderChosen, setIsFolder] = useState(false);
  const [name, setName] = useState("");
  /** The patterns as they are being written, and those that count: from when
   * one is done with writing them. */
  const [written, setWritten] = useState(noPatterns);
  const [patterns, setPatterns] = useState(noPatterns);
  /** The source whose documents they replace: chosen, or recognised by the
   * folder's name unless that was denied. */
  const [renewed, setRenewed] = useState("");
  const [isOther, setIsOther] = useState(false);
  /** So many sources of that name brought none of these documents. */
  const [passed, setPassed] = useState(0);
  const [uploadId, setUploadId] = useState(() => crypto.randomUUID());
  const [trouble, setTrouble] = useState("");
  /** Somebody else saved while the form was open. */
  const [isAnew, setIsAnew] = useState(false);
  const isSaving = useRef(false);
  const [stage, setStage] = useState("");
  const [percent, setPercent] = useState<number>();
  const [archive, setArchive] = useState<Archive | null>(null);
  const [preview, setPreview] = useState<Preview | null>(null);
  /** Those that two versions were found of, and what was said of each. */
  const [asked, setAsked] = useState<Conflict[]>([]);
  const [choices, setChoices] = useState<Record<string, Said>>({});
  /** The same, for an answer that comes while something newer is read. */
  const said = useRef<Record<string, Said>>({});
  /** The source that they were asked for. */
  const [askedInto, setAskedInto] = useState<string>();
  const [read, setRead] = useState<Read | null>(null);
  /** What that which is shown was read with: the patterns, the name, and the
   * source they go to by it. */
  const [readWith, setReadWith] = useState<{
    patterns: typeof noPatterns;
    name: string;
    into: string | undefined;
  }>({ patterns, name, into: undefined });
  const running = useRef<AbortController>(undefined);
  useEffect(() => () => running.current?.abort(), []);

  const root = isFolderChosen
    ? (files[0]?.webkitRelativePath.split("/")[0] ?? "")
    : "";
  const known = sources.filter(
    ({ kind, label }) => kind === "folder" && !!root && label === root,
  );
  const recognised = renewed || isOther ? undefined : known[passed];
  const source = sources.find(({ id }) => id === renewed) ?? recognised;
  // Files gather in one source, or in the one of that name: those that came
  // before can be replaced then, and what is not among them stays.
  const called = name.trim() || root || "Files",
    joined =
      source ??
      (isFolderChosen
        ? undefined
        : sources.find(
            ({ kind, label }) => kind === "upload" && label === called,
          ));
  const needsFolder = !!(source?.include || source?.exclude || source?.attach);
  const isFolder = isFolderChosen || needsFolder;

  // All of this is about one choice of files and one way to take them.
  if (
    useChanged([isOpen, files, isFolder, source?.id]) &&
    (preview || archive || read || asked.length || trouble)
  ) {
    setPreview(null);
    setArchive(null);
    setRead(null);
    setAsked([]);
    setChoices({});
    setTrouble("");
    setIsAnew(false);
  }

  const folder = useMemo(
    () => (isFolder ? folderOf(files, root, source, patterns) : undefined),
    [files, isFolder, root, source, patterns],
  );

  /** What adding them would do, with what was said of each that has two
   * versions. */
  async function look(
    answers: Record<string, Said> = {},
    of = asked,
    /** Because somebody else saved. */
    anew = false,
  ): Promise<Preview | undefined> {
    running.current?.abort();
    const controller = new AbortController();
    running.current = controller;
    const { signal } = controller;
    setTrouble("");
    setPercent(undefined);
    try {
      // What is shown stays until there is something newer.
      let now = readWith.patterns === patterns ? read : null;
      if (!now) {
        setStage(
          files.length === 1
            ? "Reading the file…"
            : `Reading ${files.length.toLocaleString("en")} files…`,
        );
        now = await readFiles({
          files,
          isFolder,
          folder,
          source,
          sourceId: "upload:" + uploadId,
          signal,
          onLarge: (done) => {
            setStage("Reading the large files…");
            setPercent(done);
          },
        });
        signal.throwIfAborted();
        setRead(now);
      }
      setReadWith({ patterns, name, into: joined?.id });
      if (now.archive) {
        setStage("Reading the archive…");
        // The whole archive is what is sent: not taken apart and put together
        // once more.
        const found = await apiJson(
          "architecture/history-preview",
          { body: now.archive },
          signal,
        );
        signal.throwIfAborted();
        setArchive(archiveSchema.parse(found));
        return;
      }
      if ("documents" in now.body && !now.body.documents.length)
        return void setPreview(null);
      setStage("Comparing them with what is here…");
      const from = joined
        ? {
            id: joined.id,
            label: joined.label,
            kind: joined.kind,
            ...(joined.selection ? { selection: joined.selection } : {}),
          }
        : {
            id: "upload:" + uploadId,
            label: called,
            kind: isFolder ? "folder" : "upload",
            ...(folder && !("trouble" in folder) ? folder.patterns : {}),
          };
      const found = importPreviewSchema.parse(
        await api(
          "architecture/import-preview",
          {
            label: `Documents from ${from.label}`.slice(0, 160),
            ...now.body,
            source: from,
            mode: source ? "refresh" : "add",
            resolutions: of.flatMap((one) => {
              const { path, localHash, incomingHash } = one,
                choice = answerFor(one, answers[path]);
              return choice ? [{ path, localHash, incomingHash, choice }] : [];
            }),
          },
          signal,
        ),
      );
      signal.throwIfAborted();
      // The same name alone does not make it the same folder: something of it
      // came before, or what is not in it would be taken out for nothing.
      if (recognised && !found.broughtBefore?.length) {
        said.current = {};
        return void setPassed(passed + 1);
      }
      // Said with what it brings, so that nothing moves before.
      if (anew) setIsAnew(true);
      if (found.conflicts.length) {
        // An answer is about two texts, and holds as long as both are these.
        const held = Object.fromEntries(
          found.conflicts.flatMap((one) => {
            const before = asked.find(({ path }) => path === one.path),
              answer = said.current[one.path];
            return answer &&
              answerFor(one, answer) &&
              before?.localHash === one.localHash &&
              before.incomingHash === one.incomingHash
              ? [[one.path, answer]]
              : [];
          }),
        );
        said.current = held;
        setAsked(found.conflicts);
        setAskedInto(joined?.id);
        setChoices(held);
        if (found.conflicts.every(({ path }) => held[path]))
          return await look(held, found.conflicts);
      } else if (!Object.keys(answers).length) {
        said.current = {};
        setAsked([]);
        setChoices({});
      }
      setPreview(found);
      return found;
    } catch (error) {
      if (!signal.aborted) {
        setPreview(null);
        setTrouble(error instanceof Error ? error.message : String(error));
      }
    } finally {
      if (running.current === controller) {
        running.current = undefined;
        setStage("");
      }
    }
  }
  // The files are all that is asked for: they are read once they are chosen.
  const lookAt = useEffectEvent(() => {
    if (files.length) void look();
  });
  useEffect(() => lookAt(), [files, source?.id, patterns]);
  const lookAnew = useEffectEvent(() => {
    // The page may learn only now what the plan is that they were compared with.
    if (isSaving.current || !preview || !revision) return;
    if (preview.baseRevision === revision) return;
    void look({}, asked, true);
  });
  useEffect(() => lookAnew(), [revision]);

  function choose(chosen: File[], folderOnes = false) {
    if (!chosen.length) return;
    said.current = {};
    setIsOther(false);
    setPassed(0);
    setPatterns(written);
    setIsFolder(folderOnes);
    setFiles(chosen);
  }
  /** Which version stays; once it is said of all, what that does is read. */
  function decide(more: Record<string, Said>) {
    const all = { ...said.current, ...more };
    said.current = all;
    setChoices(all);
    if (!asked.every((one) => answerFor(one, all[one.path]))) return;
    // Where something newer is being read, or they were asked for another
    // source, what can be chosen is to be known first.
    void (askedInto === joined?.id && !running.current ? look(all) : look());
  }
  function close() {
    running.current?.abort();
    said.current = {};
    setIsOpen(false);
    setFiles([]);
    setIsFolder(false);
    setIsOther(false);
    setPassed(0);
    setRenewed("");
    setName("");
    setWritten(noPatterns);
    setPatterns(noPatterns);
  }
  /** Adds them as they are shown: under a name that was written since, only if
   * that does the same. */
  async function add() {
    if (!preview) return;
    let now: Preview | undefined = preview;
    if (name !== readWith.name) {
      now = await look(choices);
      if (!now || addWords(countsOf(now)) !== addWords(countsOf(preview)))
        return;
    }
    const { token, baseRevision } = now;
    await save(
      () => api("architecture/import-commit", { token }),
      addedWords(countsOf(now)),
      async () => {
        const later = await look();
        return later && later.baseRevision !== baseRevision;
      },
    );
  }
  async function save(
    what: () => Promise<unknown>,
    said: string,
    /** Compares them once more: whether the plan is another by now. Where that
     * fails it is said there. */
    anew?: () => Promise<boolean | undefined>,
  ) {
    isSaving.current = true;
    setBusy(true);
    setTrouble("");
    setStage("Adding them…");
    try {
      await what();
      await load();
      close();
      setUploadId(crypto.randomUUID());
      tellDone({ text: said, here: () => false });
      onAdded();
    } catch (error) {
      setArchive(null);
      const why = error instanceof Error ? error.message : String(error);
      // Where somebody else was first, what adding does now is to be seen
      // before; else it is refused for what it does.
      if (anew && error instanceof ApiError && error.status === 409) {
        const isAnother = await anew();
        if (isAnother) setIsAnew(true);
        else if (isAnother === false) setTrouble(why);
      } else {
        setPreview(null);
        setTrouble(why);
      }
    } finally {
      isSaving.current = false;
      setStage("");
      setBusy(false);
    }
  }
  return {
    isOpen,
    open: () => setIsOpen(true),
    close,
    files,
    choose,
    isFolder,
    needsFolder,
    root,
    folder,
    name,
    setName,
    patterns: written,
    setPatterns: setWritten,
    /** One is done with writing the name: where it leads to another source, what
     * can be replaced is another too. */
    takeName: () => {
      if (files.length && !archive && joined?.id !== readWith.into) void look();
    },
    /** One is done with writing the patterns. */
    takePatterns: () => {
      if (
        written.include !== patterns.include ||
        written.exclude !== patterns.exclude
      )
        setPatterns(written);
    },
    source,
    isRecognised: !!recognised,
    /** They come from somewhere else, although the folder is called the same. */
    deny: () => {
      said.current = {};
      setIsOther(true);
    },
    /** One that is called so came before, with none of these documents. */
    isOtherOfName: !source && !isOther && passed > 0,
    isAnew,
    renewed,
    setRenewed,
    stage,
    percent,
    trouble,
    refuse: setTrouble,
    read,
    archive,
    preview,
    asked,
    choices,
    decide,
    again: () => void look(),
    add: () => void add(),
    addArchive: () =>
      archive &&
      void save(async () => {
        await api("architecture/history-commit", { token: archive.token });
        refreshDraft();
      }, "The archive is here. Its versions are under History."),
  };
}
export type Bringing = ReturnType<typeof useBringing>;
