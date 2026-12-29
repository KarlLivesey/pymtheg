// SPDX-License-Identifier: MIT
/** Keeps what Studio knows of each design (design-results.ts) as the runs end
 * and as the files change, by whomever: an agent edits a design while a person
 * has it open. The screens are told when what is known is another.
 *
 * What is said rests on the files as they were last looked at: all of them when
 * a page is loaded, those of a check when it ends, one that Studio saved when it
 * is saved. A watch of their folders has one looked at sooner, and no more: it
 * may be silent (no watches left, a folder made again, a disk that tells
 * nothing), and nothing may be wrong for longer for it than until then. */
import { lstatSync, realpathSync, watch, type FSWatcher } from "node:fs";
import {
  basename,
  dirname,
  extname,
  isAbsolute,
  relative,
  resolve,
  sep,
} from "node:path";
import { fileStatKey } from "../graph/store-connection.js";
import { hash, identity } from "../shared/identity.js";
import { readSourceBytes } from "../shared/source-read.js";
import { decodeUtf8 } from "../shared/text.js";
import type { openDatabase } from "../storage/local.js";
import {
  askedOf,
  designsKnown,
  digestAtRun,
  dropResult,
  keepResult,
  keyOf,
  readResults,
  resultOf,
  type DesignResults,
} from "./design-results.js";
import type { DesignsKnown, StudioRun } from "./protocol.js";
import { designsMark, type DesignsRead } from "./service-source-attention.js";

/** Several notices of one save are one; those that do not end are told of
 * all the same. */
const settleMs = 100,
  longestMs = 1000;
/** Files looked at before others have their turn. */
const atOnce = 100;

const nothing: DesignsKnown = {
  designs: [],
  clean: [],
  changed: {},
  linked: designsMark({}),
};

export interface DesignKnowledge {
  readonly root: string;
  /** The runs kept whole, newest first. */
  readonly runs: readonly StudioRun[];
  readonly told: (designs: DesignsKnown) => void;
  readonly db: () => ReturnType<typeof openDatabase> | null;
  results: DesignResults | undefined;
  /** The files that the plan's connections rest on: they count as well. */
  linked: ReadonlySet<string>;
  /** The files that count, by the kept runs they were taken from. */
  files: { runs: string; names: ReadonlySet<string> } | undefined;
  /** The digest of each file that counts as it was last read, and what it was
   * read at. */
  digests: Map<string, { at: string | undefined; digest: string | null }>;
  /** The files to be looked at again; null for all. */
  noticed: Set<string> | null;
  /** By folder, each with the identity of the one it was set on. */
  watchers: Map<string, { watcher: FSWatcher; identity: string }>;
  /** Folders that count and are not there: looked for when something is made
   * in the one above them that is. */
  awaited: Set<string>;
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
    linked: new Set(),
    files: undefined,
    digests: new Map(),
    noticed: null,
    watchers: new Map(),
    awaited: new Set(),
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
  for (const { watcher } of knowledge.watchers.values()) watcher.close();
  knowledge.watchers.clear();
}

/** What is known, with `again` looked at: the files a run reached, one by its
 * path, or "all". It never fails: what cannot be looked at leaves
 * what was known. */
export function lookAtDesigns(
  knowledge: DesignKnowledge,
  again?: StudioRun | string,
): Promise<DesignsKnown> {
  return inTurn(knowledge, () => {
    const named = nameIn(knowledge.root);
    if (again === "all") knowledge.noticed = null;
    else if (typeof again === "string") knowledge.noticed?.add(named(again));
    else if (again?.report)
      for (const file of [
        ...reachedBy(again, named),
        ...again.report.diagnostics.map(({ span }) => named(span.file)),
      ])
        knowledge.noticed?.add(file);
  });
}

/** How the designs are that the plan's connections rest on, each looked at. */
export async function linkedDesigns(
  knowledge: DesignKnowledge,
): Promise<string> {
  await inTurn(knowledge, () => {
    for (const file of knowledge.linked) knowledge.noticed?.add(file);
  });
  return knowledge.known.linked;
}
/** The plan was judged by these: they are watched from here on. That others
 * are is not told, only that one is not as it was read. */
export function watchLinked(knowledge: DesignKnowledge, read: DesignsRead) {
  void inTurn(
    knowledge,
    () => {
      knowledge.linked = new Set(Object.keys(read));
    },
    designsMark(read),
  );
}
/** One look after the other, each with what is to be looked at first. */
function inTurn(
  knowledge: DesignKnowledge,
  begin: () => void,
  linkedAs?: string,
): Promise<DesignsKnown> {
  const next = knowledge.looking.then(async () => {
    if (knowledge.closed) return knowledge.known;
    begin();
    try {
      return await look(knowledge, linkedAs);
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

async function look(
  knowledge: DesignKnowledge,
  /** Expected of the files that the plan's connections rest on: no news. */
  linkedAs?: string,
): Promise<DesignsKnown> {
  const { root, digests } = knowledge;
  const results = (knowledge.results ??= readResults(knowledge.db()));
  const named = nameIn(root);
  const runs = knowledge.runs.filter(
    (run) => run.status === "completed" && run.report,
  );
  const reached = new Map(
    runs.map((run) => [run, new Set(reachedBy(run, named))]),
  );
  await digestAll(knowledge, withLinked(knowledge, results, reached));
  const digestOf = (file: string) => digests.get(file)?.digest ?? null;
  const changed: DesignsKnown["changed"] = {};
  // The newest of each kind: an older one says nothing any more.
  const seen = new Set<string>();
  for (const [run, of] of reached) {
    const atRun = digestAtRun(run, named, digestOf);
    const others = [...of].filter((file) => digestOf(file) !== atRun(file));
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
  const known = {
    ...designsKnown(results.values(), digestOf),
    changed,
    linked: designsMark(
      Object.fromEntries([...knowledge.linked].map((f) => [f, digestOf(f)])),
    ),
  };
  watchFolders(knowledge, withLinked(knowledge, results, reached));
  const said = JSON.stringify(known);
  if (said !== knowledge.said && !knowledge.closed) {
    const isExpected =
      known.linked === linkedAs &&
      JSON.stringify({ ...known, linked: knowledge.known.linked }) ===
        knowledge.said;
    knowledge.known = known;
    knowledge.said = said;
    if (!isExpected) knowledge.told(known);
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

const withLinked = (...of: Parameters<typeof filesThatCount>) =>
  new Set([...filesThatCount(...of), ...of[0].linked]);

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
  const there = new Set(
    run.symbols
      .filter(({ span }) => named(span.file) === file)
      .map(({ id }) => id.slice(id.indexOf("#"))),
  );
  // A file that cannot be read says nothing of what is in it.
  if (!there.size) return;
  for (const [key, result] of knowledge.results!)
    if (
      result.file === file &&
      result.entry.startsWith(file + "#") &&
      !there.has(result.entry.slice(file.length))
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
  const path = resolve(root, file),
    at = statKey(path);
  if (at !== undefined && digests.get(file)?.at === at) return;
  const read = await digestAt(root, path);
  digests.set(file, {
    // Changed while it was read, it is read again the next time.
    at: statKey(path) === at ? at : undefined,
    digest: read,
  });
}
/** Undefined where nothing is, or where one may not look. */
function statKey(path: string) {
  try {
    return fileStatKey(path);
  } catch {
    return undefined;
  }
}

/** What is at a path (`DigestOf`), by what a check takes for a design. */
async function digestAt(root: string, path: string): Promise<string | null> {
  try {
    const file = realpathSync(path);
    const name = relative(root, file);
    if (
      name === ".." ||
      name.startsWith(".." + sep) ||
      isAbsolute(name) ||
      extname(file) !== identity.extension
    )
      return "";
    const bytes = await readSourceBytes(file, new AbortController().signal);
    return hash(decodeUtf8(bytes, file));
  } catch (error) {
    return (error as NodeJS.ErrnoException).code === "ENOENT" ? null : "";
  }
}

/** A folder and when it was made: one made in its place can have its number.
 * Null where there is none. */
function folderNow(path: string): string | null {
  const now = lstatSync(path, { bigint: true, throwIfNoEntry: false });
  return now?.isDirectory() ? `${now.dev}:${now.ino}:${now.birthtimeNs}` : null;
}

/** Watches the folders of the files that count, and no others; for one that is
 * not there, the nearest above it that is. */
function watchFolders(knowledge: DesignKnowledge, files: ReadonlySet<string>) {
  if (knowledge.closed) return;
  const { root, watchers } = knowledge;
  const folders = new Map<string, string>();
  const awaited = (knowledge.awaited = new Set());
  const known = new Map<string, string | null>();
  const identityOf = (folder: string) => {
    let identity = known.get(folder);
    if (identity === undefined)
      known.set(folder, (identity = folderNow(resolve(root, folder))));
    return identity;
  };
  for (const file of files) {
    if (file.startsWith("../")) continue;
    let folder = dirname(file),
      identity = identityOf(folder);
    while (identity === null && folder !== ".") {
      awaited.add(folder);
      folder = dirname(folder);
      identity = identityOf(folder);
    }
    if (identity !== null) folders.set(folder, identity);
  }
  // Gone, no longer needed, or another folder in the place of the one watched.
  for (const [folder, { watcher, identity }] of watchers)
    if (folders.get(folder) !== identity) {
      watcher.close();
      watchers.delete(folder);
    }
  for (const [folder, identity] of folders) {
    if (watchers.has(folder)) continue;
    try {
      const watcher = watch(
        resolve(root, folder),
        { persistent: false },
        (_event, name) => {
          const path = folder === "." ? name : `${folder}/${name}`;
          // Of the folder itself, or without a name: all of it.
          if (name === null || name === basename(resolve(root, folder))) {
            // It may have been removed and made again: set anew.
            watcher.close();
            if (watchers.get(folder)?.watcher === watcher)
              watchers.delete(folder);
            return notice(knowledge, undefined);
          }
          if (knowledge.digests.has(path!)) return notice(knowledge, path!);
          if (knowledge.awaited.has(path!)) notice(knowledge, undefined);
        },
      );
      watcher.on("error", () => {
        watcher.close();
        if (watchers.get(folder)?.watcher === watcher) watchers.delete(folder);
      });
      watchers.set(folder, { watcher, identity });
    } catch {
      // No watches left.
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
