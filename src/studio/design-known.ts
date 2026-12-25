// SPDX-License-Identifier: MIT
/** Keeps what Studio knows of each design (design-results.ts) as the runs end
 * and as the files change, by whomever: an agent edits a design while a person
 * has it open. The folders of the files that were read are watched; a notice
 * has their digests taken again, and the screens are told when that changes
 * what is known. */
import { watch, type FSWatcher } from "node:fs";
import { dirname, relative, resolve, sep } from "node:path";
import { fileStatKey } from "../graph/store-connection.js";
import { hash } from "../shared/identity.js";
import { readSourceBytes } from "../shared/source-read.js";
import { decodeUtf8 } from "../shared/text.js";
import type { openDatabase } from "../storage/local.js";
import {
  designsKnown,
  dropResult,
  keepResult,
  keyOf,
  readResults,
  resultOf,
  type DesignResults,
} from "./design-results.js";
import type { DesignsKnown, StudioRun } from "./protocol.js";

/** Several notices of one save are one. */
const settleMs = 100;

const nothing: DesignsKnown = { designs: [], changed: {} };

export interface DesignKnowledge {
  readonly root: string;
  /** The runs kept whole, newest first. */
  readonly runs: readonly StudioRun[];
  readonly told: (designs: DesignsKnown) => void;
  readonly db: () => ReturnType<typeof openDatabase> | null;
  results: DesignResults | undefined;
  /** The digest of a file as it was last read, and what it was read at. */
  digests: Map<string, { at: string; digest: string | null }>;
  watchers: Map<string, FSWatcher>;
  timer: NodeJS.Timeout | undefined;
  /** One look after the other. */
  looking: Promise<DesignsKnown>;
  last: string;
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
    digests: new Map(),
    watchers: new Map(),
    timer: undefined,
    looking: Promise.resolve(nothing),
    last: JSON.stringify(nothing),
    closed: false,
  };
}

export function closeDesignKnowledge(knowledge: DesignKnowledge) {
  knowledge.closed = true;
  clearTimeout(knowledge.timer);
  for (const watcher of knowledge.watchers.values()) watcher.close();
  knowledge.watchers.clear();
}

/** What is known now, from the files as they are; the screens are told when
 * it is another than they were told last. */
export function lookAtDesigns(
  knowledge: DesignKnowledge,
): Promise<DesignsKnown> {
  const next = knowledge.looking.then(
    () => look(knowledge),
    () => look(knowledge),
  );
  knowledge.looking = next;
  return next;
}

async function look(knowledge: DesignKnowledge): Promise<DesignsKnown> {
  const { root, runs } = knowledge;
  const results = (knowledge.results ??= readResults(knowledge.db()));
  const named = (file: string) =>
    relative(root, resolve(root, file)).split(sep).join("/");
  const digestOf = (file: string) => digestNow(knowledge, file);
  const changed: DesignsKnown["changed"] = {};
  // The newest of each kind: an older one says nothing any more.
  const seen = new Set<string>();
  for (const run of [...runs]) {
    const result = await resultOf(run, named, digestOf);
    if (!result) continue;
    const others: string[] = [];
    for (const [file, was] of Object.entries(result.read))
      if ((await digestOf(file)) !== was) others.push(file);
    // The text someone had not saved is their own, not a change.
    const unsaved = new Set(Object.keys(run.request.buffers).map(named));
    const since = others.filter((file) => !unsaved.has(file));
    if (since.length) changed[run.id] = since;
    const key = keyOf(result);
    if (seen.has(key)) continue;
    // One of a text that was never saved is not of the file.
    if (others.length && results.get(key)?.run !== run.id) continue;
    seen.add(key);
    if (results.get(key)?.run === run.id) continue;
    results.set(key, result);
    keepResult(knowledge.db(), result);
    if (result.check === "check") forgetGone(knowledge, result.file, run);
  }
  for (const [key, { file }] of results)
    if ((await digestOf(file)) === null) {
      results.delete(key);
      dropResult(knowledge.db(), key);
    }
  const known: DesignsKnown = {
    designs: await designsKnown(results.values(), digestOf),
    changed,
  };
  watchRead(knowledge, results, runs, named);
  const said = JSON.stringify(known);
  if (said !== knowledge.last && !knowledge.closed) {
    knowledge.last = said;
    knowledge.told(known);
  }
  return known;
}

/** A flow or machine that is in the file no longer cannot be verified again. */
function forgetGone(knowledge: DesignKnowledge, file: string, run: StudioRun) {
  const there = new Set(run.symbols.map(({ id }) => id));
  // A file that cannot be read says nothing of what is in it.
  if (!there.size) return;
  for (const [key, result] of knowledge.results!)
    if (result.file === file && result.entry && !there.has(result.entry)) {
      knowledge.results!.delete(key);
      dropResult(knowledge.db(), key);
    }
}

async function digestNow(
  { root, digests }: DesignKnowledge,
  file: string,
): Promise<string | null> {
  // What is outside the project is no design of it (a project that was moved).
  if (file.startsWith("../")) return null;
  const path = resolve(root, file);
  const at = fileStatKey(path);
  if (at === undefined) return null;
  const kept = digests.get(file);
  if (kept?.at === at) return kept.digest;
  let digest: string | null;
  try {
    const bytes = await readSourceBytes(path, new AbortController().signal);
    digest = hash(decodeUtf8(bytes, path));
  } catch {
    digest = "";
  }
  // Only what was read while it stood still.
  if (fileStatKey(path) === at) digests.set(file, { at, digest });
  return digest;
}

/** Watches the folders of all files that were read, and no others. Where a
 * folder cannot be watched the files are looked at when a page asks. */
function watchRead(
  knowledge: DesignKnowledge,
  results: DesignResults,
  runs: readonly StudioRun[],
  named: (file: string) => string,
) {
  if (knowledge.closed) return;
  const files = new Set<string>();
  for (const { read, found } of results.values())
    for (const file of [...Object.keys(read), ...Object.keys(found)])
      files.add(file);
  for (const { report } of runs)
    for (const { file } of report?.snapshot.files ?? []) files.add(named(file));
  const folders = new Set(
    [...files].map((file) => dirname(resolve(knowledge.root, file))),
  );
  for (const [folder, watcher] of knowledge.watchers)
    if (!folders.has(folder)) {
      watcher.close();
      knowledge.watchers.delete(folder);
    }
  const notice = () => {
    clearTimeout(knowledge.timer);
    knowledge.timer = setTimeout(
      () => void lookAtDesigns(knowledge).catch(() => {}),
      settleMs,
    );
    knowledge.timer.unref();
  };
  for (const folder of folders) {
    if (knowledge.watchers.has(folder)) continue;
    try {
      const watcher = watch(folder, { persistent: false }, notice);
      watcher.on("error", () => {
        watcher.close();
        knowledge.watchers.delete(folder);
      });
      knowledge.watchers.set(folder, watcher);
    } catch {
      // Gone, or no watches left: looked at when a page asks.
    }
  }
}
