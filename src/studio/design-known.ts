// SPDX-License-Identifier: MIT
/** Keeps what Studio knows of each design (design-results.ts) as the runs end
 * and as the files change, by whomever: an agent edits a design while a person
 * has it open. The folders of the files that count are watched; the digest of
 * a file is taken again when it is noticed, and of all when a page is loaded.
 * The screens are told when what is known is another. */
import { watch, type FSWatcher } from "node:fs";
import { basename, dirname, relative, resolve, sep } from "node:path";
import { fileStatKey } from "../graph/store-connection.js";
import { hash } from "../shared/identity.js";
import { readSourceBytes } from "../shared/source-read.js";
import { decodeUtf8 } from "../shared/text.js";
import type { openDatabase } from "../storage/local.js";
import {
  askedOf,
  designsKnown,
  dropResult,
  keepResult,
  keyOf,
  readResults,
  resultOf,
  type DesignResults,
} from "./design-results.js";
import type { DesignsKnown, StudioRun } from "./protocol.js";

/** Several notices of one save are one; those that do not end are told of
 * all the same. */
const settleMs = 100,
  longestMs = 1000;
/** Files looked at before others have their turn. */
const atOnce = 100;

const nothing: DesignsKnown = { designs: [], changed: {} };

export interface DesignKnowledge {
  readonly root: string;
  /** The runs kept whole, newest first. */
  readonly runs: readonly StudioRun[];
  readonly told: (designs: DesignsKnown) => void;
  readonly db: () => ReturnType<typeof openDatabase> | null;
  results: DesignResults | undefined;
  /** The files that count, by the kept runs they were taken from. */
  files: { runs: string; names: ReadonlySet<string> } | undefined;
  /** The digest of each file that counts as it was last read, and what it was
   * read at. */
  digests: Map<string, { at: string | undefined; digest: string | null }>;
  /** The files to be looked at again; null for all. */
  noticed: Set<string> | null;
  watchers: Map<string, FSWatcher>;
  timer: NodeJS.Timeout | undefined;
  since: number | undefined;
  /** One look after the other. */
  looking: Promise<DesignsKnown>;
  known: DesignsKnown;
  said: string;
  closed: boolean;
}

export function createDesignKnowledge(
  root: string,
  runs: readonly StudioRun[],
  db: DesignKnowledge["db"],
  told: DesignKnowledge["told"],
): DesignKnowledge {
  return {
    root,
    runs,
    told,
    db,
    results: undefined,
    files: undefined,
    digests: new Map(),
    noticed: null,
    watchers: new Map(),
    timer: undefined,
    since: undefined,
    looking: Promise.resolve(nothing),
    known: nothing,
    said: JSON.stringify(nothing),
    closed: false,
  };
}

export function closeDesignKnowledge(knowledge: DesignKnowledge) {
  knowledge.closed = true;
  clearTimeout(knowledge.timer);
  for (const watcher of knowledge.watchers.values()) watcher.close();
  knowledge.watchers.clear();
}

/** What is known, after a check or a notice; with `all`, from every file as it
 * is now. It never fails: what cannot be looked at leaves what was known. */
export function lookAtDesigns(
  knowledge: DesignKnowledge,
  all = false,
): Promise<DesignsKnown> {
  const next = knowledge.looking.then(async () => {
    if (knowledge.closed) return knowledge.known;
    if (all) knowledge.noticed = null;
    try {
      return await look(knowledge);
    } catch {
      return knowledge.known;
    }
  });
  knowledge.looking = next;
  return next;
}

/** A path within the project; one outside it begins with "../". */
const nameIn = (root: string) => (file: string) =>
  relative(root, resolve(root, file)).split(sep).join("/");

async function look(knowledge: DesignKnowledge): Promise<DesignsKnown> {
  const { root, digests } = knowledge;
  const results = (knowledge.results ??= readResults(knowledge.db()));
  const named = nameIn(root);
  const runs = knowledge.runs.filter(
    (run) => run.status === "completed" && run.report,
  );
  const reached = new Map(
    runs.map((run) => [run, new Set(reachedBy(run, named))]),
  );
  await digestAll(knowledge, filesThatCount(knowledge, results, reached));
  const digestOf = (file: string) => digests.get(file)?.digest ?? null;
  const changed: DesignsKnown["changed"] = {};
  // The newest of each kind: an older one says nothing any more.
  const seen = new Set<string>();
  for (const [run, of] of reached) {
    const read = new Map(
      run.report!.snapshot.files.map((f) => [named(f.file), f.hash]),
    );
    const others = [...of].filter((file) => digestOf(file) !== read.get(file));
    // The text someone had not saved is their own, not a change.
    const unsaved = new Set(Object.keys(run.request.buffers).map(named));
    const since = others.filter((file) => !unsaved.has(file));
    if (since.length) changed[run.id] = since;
    const key = keyOf(askedOf(run, named));
    if (seen.has(key)) continue;
    // One of a text that was never saved is not of the file.
    if (others.length && results.get(key)?.run !== run.id) continue;
    seen.add(key);
    if (results.get(key)?.run === run.id) continue;
    const result = resultOf(run, named, digestOf)!;
    results.set(key, result);
    knowledge.files = undefined;
    keep(knowledge, () => keepResult(knowledge.db(), result));
    if (result.check === "check") forgetGone(knowledge, result.file, run);
  }
  for (const [key, { file }] of results)
    if (digestOf(file) === null) forget(knowledge, key);
  const known = { designs: designsKnown(results.values(), digestOf), changed };
  watchFolders(knowledge, filesThatCount(knowledge, results, reached));
  const said = JSON.stringify(known);
  if (said !== knowledge.said && !knowledge.closed) {
    knowledge.known = known;
    knowledge.said = said;
    knowledge.told(known);
  }
  return knowledge.known;
}

/** What a run's file reaches through its imports. A run kept by an earlier
 * version does not say it: then all it read. */
function reachedBy(
  { reaches, request, report }: StudioRun,
  named: (file: string) => string,
): string[] {
  const file = named(request.file);
  const said = Object.entries(reaches ?? {}).find(([of]) => named(of) === file);
  return (said?.[1] ?? report!.snapshot.files.map((f) => f.file)).map(named);
}

/** Every file a result or a kept run speaks of or reaches. Gone through anew
 * only when there is another of these. */
function filesThatCount(
  knowledge: DesignKnowledge,
  results: DesignResults,
  reached: ReadonlyMap<StudioRun, ReadonlySet<string>>,
): ReadonlySet<string> {
  const runs = [...reached.keys()].map(({ id }) => id).join();
  if (knowledge.files?.runs === runs) return knowledge.files.names;
  const names = new Set<string>();
  for (const { file, read, found } of results.values()) {
    names.add(file);
    for (const other of read.imports) names.add(other);
    for (const [other, met] of Object.entries(found)) {
      names.add(other);
      for (const one of met.read?.imports ?? []) names.add(one);
    }
  }
  const named = nameIn(knowledge.root);
  for (const [run, of] of reached) {
    for (const file of of) names.add(file);
    for (const { span } of run.report!.diagnostics) names.add(named(span.file));
  }
  knowledge.files = { runs, names };
  return names;
}

/** What is kept is a convenience: without room for it, it holds until Studio
 * ends. */
function keep({ closed }: DesignKnowledge, write: () => void) {
  if (closed) return;
  try {
    write();
  } catch {
    // The next check tries again.
  }
}
function forget(knowledge: DesignKnowledge, key: string) {
  knowledge.results!.delete(key);
  knowledge.files = undefined;
  keep(knowledge, () => dropResult(knowledge.db(), key));
}
/** A flow or machine that is in the file no longer cannot be verified again. */
function forgetGone(knowledge: DesignKnowledge, file: string, run: StudioRun) {
  const named = nameIn(knowledge.root);
  const there = new Set(run.symbols.map(({ id }) => id));
  // A file that cannot be read says nothing of what is in it.
  if (!there.size) return;
  for (const [key, result] of knowledge.results!)
    if (
      result.file === file &&
      result.entry &&
      named(result.entry.slice(0, result.entry.indexOf("#"))) === file &&
      !there.has(result.entry)
    )
      forget(knowledge, key);
}

/** Brings the digests of `files` up to date: of those noticed, and those not
 * read before. */
async function digestAll(
  knowledge: DesignKnowledge,
  files: ReadonlySet<string>,
) {
  const { digests, noticed } = knowledge;
  knowledge.noticed = new Set();
  for (const file of digests.keys()) if (!files.has(file)) digests.delete(file);
  let looked = 0;
  for (const file of files) {
    if (noticed && !noticed.has(file) && digests.has(file)) continue;
    await digest(knowledge, file);
    if (++looked % atOnce === 0) await new Promise(setImmediate);
  }
}

async function digest({ root, digests }: DesignKnowledge, file: string) {
  // What is outside the project is no design of it (a project that was moved).
  const path = file.startsWith("../") ? undefined : resolve(root, file);
  const at = path && fileStatKey(path);
  if (!path || at === undefined) {
    digests.set(file, { at: undefined, digest: null });
    return;
  }
  if (digests.get(file)?.at === at) return;
  let read = "";
  try {
    const bytes = await readSourceBytes(path, new AbortController().signal);
    read = hash(decodeUtf8(bytes, path));
  } catch {
    // It is there and cannot be read: another text than any that was checked.
  }
  digests.set(file, {
    // Changed while it was read, it is read again the next time.
    at: fileStatKey(path) === at ? at : undefined,
    digest: read,
  });
}

/** Watches the folders of the files that count, and no others. Where a folder
 * cannot be watched its files are looked at when a page is loaded. */
function watchFolders(knowledge: DesignKnowledge, files: ReadonlySet<string>) {
  if (knowledge.closed) return;
  const { root, watchers } = knowledge;
  const folders = new Set<string>();
  for (const file of files)
    if (!file.startsWith("../")) folders.add(dirname(file));
  for (const [folder, watcher] of watchers)
    if (!folders.has(folder)) {
      watcher.close();
      watchers.delete(folder);
    }
  for (const folder of folders) {
    if (watchers.has(folder)) continue;
    try {
      const watcher = watch(
        resolve(root, folder),
        { persistent: false },
        (_event, name) => {
          // Of the folder itself, or without a name: all of it.
          const whole = name === null || name === basename(folder);
          const file = whole
            ? undefined
            : folder === "."
              ? name
              : `${folder}/${name}`;
          if (file !== undefined && !knowledge.digests.has(file)) return;
          notice(knowledge, file);
        },
      );
      watcher.on("error", () => {
        watcher.close();
        watchers.delete(folder);
      });
      watchers.set(folder, watcher);
    } catch {
      // Gone, or no watches left.
    }
  }
}

function notice(knowledge: DesignKnowledge, file: string | undefined) {
  if (knowledge.closed) return;
  if (file === undefined) knowledge.noticed = null;
  else knowledge.noticed?.add(file);
  const now = performance.now();
  knowledge.since ??= now;
  clearTimeout(knowledge.timer);
  knowledge.timer = setTimeout(
    () => {
      knowledge.since = undefined;
      void lookAtDesigns(knowledge);
    },
    Math.max(0, Math.min(settleMs, knowledge.since + longestMs - now)),
  );
  knowledge.timer.unref();
}
