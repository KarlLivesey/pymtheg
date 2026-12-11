// SPDX-License-Identifier: MIT
/**
 * C-45s: what a session keeps, saved for the next session on the same
 * store, so that its first run starts where the last left off instead of
 * redoing work a kept value would skip (a restarted sync process, say).
 *
 * - Only values a module sets with `save` are saved (`KeptState.set`), as
 *   plain JSON. A saved value decides nothing by itself: it is handed to
 *   the module exactly as a kept one would be, and the module checks it as
 *   it checks a kept one.
 * - The file belongs to one build (its folder, `buildDigest`), one store
 *   (its name, from the store's path and project id) and one completion:
 *   the session's scope (`savedScope`), the completion record's fingerprint
 *   and the sequence value the completion was published at (C-62). A session takes
 *   it only when its first run's baseline saw that same completion, so a
 *   run by anyone after the save (a command-line index, another session)
 *   leaves it unused: every publication advances the sequence.
 * - Two sessions on one store both write it; the last write wins, and it
 *   names its own completion, so a session whose baseline saw another
 *   completion does not use it.
 * - It lives in the user's cache folder, never in the checkout
 *   (`usedCacheFolder`): a repository cannot supply it. Without such a
 *   folder nothing is saved or read.
 * - Each write goes to a temporary file renamed into place. A body (the
 *   values, a page at a time: session-saved-body.ts) is written only when
 *   a saved value changed; the small header
 *   naming it is written at every completion. Files of any store untouched
 *   for `UNUSED_AGE_MS` are removed when a body is written.
 * - Saving and reading are an optimisation: any failure, or anything not
 *   exactly as expected, leaves the session as it would be without them.
 */
import { createHash, randomUUID } from "node:crypto";
import {
  readdirSync,
  readFileSync,
  realpathSync,
  renameSync,
  rmSync,
  statSync,
  utimesSync,
  writeFileSync,
} from "node:fs";
import { join, relative, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { UNUSED_AGE_MS, usedCacheFolder } from "./cache-prune.js";
import { analysisSettingsKey } from "./commands-settings.js";
import { readBody, writeBody } from "./session-saved-body.js";
import { count } from "./work.js";
import {
  dropSession,
  type IndexSession,
  type Kept,
  type SavedEntry,
  type SessionRun,
  type SessionScope,
} from "./session.js";

/** The saved files' layout; another layout is not read. */
const FORMAT = 3;
const NAMESPACE = "index-sessions";

let digest: string | undefined;
/**
 * The running build: the package manifest's text, and each built file's
 * path, size and modification time. Read once per process.
 */
function buildDigest(): string {
  if (digest !== undefined) return digest;
  const built = fileURLToPath(new URL("..", import.meta.url));
  const hash = createHash("sha256");
  hash.update(`${FORMAT}\n`);
  try {
    hash.update(readFileSync(join(built, "..", "package.json")));
  } catch {
    // No manifest beside the build: its files still name it.
  }
  const files = readdirSync(built, { recursive: true, withFileTypes: true })
    .filter((entry) => entry.isFile())
    .map((entry) => join(entry.parentPath, entry.name))
    .sort();
  for (const path of files) {
    const stat = statSync(path);
    hash.update(`${relative(built, path)}\0${stat.size}\0${stat.mtimeMs}\n`);
  }
  digest = hash.digest("hex").slice(0, 24);
  return digest;
}

/**
 * Finds where `session` saves its state for the store at `storePath` with
 * `projectId`, once per store; none when there is no cache folder outside
 * the checkout (`usedCacheFolder`).
 */
export async function placeSaved(
  session: IndexSession,
  root: string,
  storePath: string,
  projectId: string,
): Promise<void> {
  let path = resolve(storePath);
  try {
    path = realpathSync(path);
  } catch {
    // A store not yet created: named by its path as given.
  }
  const store = `${path}\0${projectId}`;
  if (session.saved?.store === store) return;
  session.saved = undefined;
  try {
    const folder = await usedCacheFolder(root, NAMESPACE, buildDigest());
    if (!folder) return;
    const stem = createHash("sha256").update(store).digest("hex").slice(0, 32);
    session.saved = { store, folder, stem };
  } catch {
    // Nothing saved or read.
  }
}

/**
 * The scope a saved file is for: the session's, with its settings as a
 * stored analysis rests on them (`analysisSettingsKey`, all but trust). A
 * trust change drops what a session keeps (C-45), but a saved value is
 * checked by its module as a kept one is, and trust reaches an analysis
 * only through the toolchain routes, which the scope still compares: the
 * next session under another trust answer may start from it.
 */
const savedScope = (scopeKey: string) => {
  const scope = JSON.parse(scopeKey) as SessionScope;
  return JSON.stringify({
    ...scope,
    settings: analysisSettingsKey(scope.settings),
  });
};

const headerPath = (folder: string, stem: string) =>
  join(folder, `${stem}.json`);
const bodyPath = (folder: string, stem: string, name: string) =>
  join(folder, `${stem}.${name}.body.json`);

function writeAtomic(path: string, write: (path: string) => void): void {
  const temporary = `${path}.${randomUUID()}.tmp`;
  write(temporary);
  try {
    renameSync(temporary, path);
  } catch (error) {
    rmSync(temporary, { force: true });
    throw error;
  }
}

/**
 * Before `confirmRun`: when the session holds nothing for the completion
 * the run's baseline saw (`completion`, at `sequence`), takes what the last
 * session saved for exactly that completion, as if this session had kept
 * it. No new trust: `confirmRun` hands it to modules as kept state, which
 * each module checks as it does every kept value (Rust re-reads the
 * identity of each file its reads list, `readsHold`) before skipping any
 * work.
 */
export function loadSaved(
  run: SessionRun,
  completion: string | null,
  sequence: string | null | undefined,
): void {
  const session = run.session;
  const place = session.saved;
  if (
    !place ||
    completion === null ||
    sequence == null ||
    session.completion === completion
  )
    return;
  try {
    const header: unknown = JSON.parse(
      readFileSync(headerPath(place.folder, place.stem), "utf8"),
    );
    if (
      typeof header !== "object" ||
      header === null ||
      Reflect.get(header, "format") !== FORMAT ||
      Reflect.get(header, "scope") !== savedScope(run.scopeKey) ||
      Reflect.get(header, "completion") !== completion ||
      Reflect.get(header, "sequence") !== sequence
    )
      return;
    const name: unknown = Reflect.get(header, "body");
    if (typeof name !== "string" || !/^[0-9a-f-]{36}$/.test(name)) return;
    const entries = readBody(bodyPath(place.folder, place.stem, name));
    dropSession(session);
    for (const [module, valueName, key, value] of entries) {
      const map = session.kept.get(module) ?? new Map<string, Kept>();
      map.set(valueName, { key, value, save: true });
      session.kept.set(module, map);
    }
    session.scopeKey = run.scopeKey;
    session.completion = completion;
    place.last = { name, entries };
    count("session.savedLoaded");
  } catch {
    // Nothing saved for this store, or unreadable: nothing is taken.
  }
}

/** The saved values the session keeps now. */
function savedEntries(session: IndexSession): SavedEntry[] {
  const entries: SavedEntry[] = [];
  for (const [module, values] of session.kept)
    for (const [name, kept] of values)
      if (kept.save) entries.push([module, name, kept.key, kept.value]);
  return entries;
}

const sameEntries = (a: readonly SavedEntry[], b: readonly SavedEntry[]) =>
  a.length === b.length &&
  a.every((entry, i) => entry.every((part, j) => part === b[i]![j]));

/**
 * After `completeRun`: saves what the session keeps with `save`, for the
 * completion just published at `sequence`. The body is written again only
 * when a saved value changed; the header naming the completion always is.
 */
export function saveKept(
  session: IndexSession,
  sequence: string | undefined,
): void {
  const place = session.saved;
  if (
    !place ||
    sequence === undefined ||
    session.completion === undefined ||
    session.scopeKey === undefined
  )
    return;
  const header = headerPath(place.folder, place.stem);
  try {
    const entries = savedEntries(session);
    if (!entries.length) {
      rmSync(header, { force: true });
      return;
    }
    let last = place.last;
    if (!last || !sameEntries(last.entries, entries)) {
      const name = randomUUID();
      writeAtomic(bodyPath(place.folder, place.stem, name), (path) =>
        writeBody(path, entries),
      );
      last = { name, entries };
      place.last = last;
      count("session.savedBody");
      prune(place.folder, place.stem, name);
    } else {
      // Still in use: kept from pruning.
      const now = new Date();
      utimesSync(bodyPath(place.folder, place.stem, last.name), now, now);
    }
    const text = JSON.stringify({
      format: FORMAT,
      scope: savedScope(session.scopeKey),
      completion: session.completion,
      sequence,
      body: last.name,
    });
    writeAtomic(header, (path) => writeFileSync(path, text));
  } catch {
    // Not saved: the next session starts without it.
    place.last = undefined;
  }
}

/**
 * Removes this store's other bodies, and any saved file in the folder
 * untouched for `UNUSED_AGE_MS` (stores not opened again).
 */
function prune(folder: string, stem: string, body: string): void {
  const now = Date.now();
  for (const name of readdirSync(folder)) {
    if (!name.endsWith(".json")) continue;
    const path = join(folder, name);
    try {
      const ours = name.startsWith(`${stem}.`) && name.endsWith(".body.json");
      if (ours && name !== `${stem}.${body}.body.json`) {
        rmSync(path, { force: true });
        continue;
      }
      if (now - statSync(path).mtimeMs > UNUSED_AGE_MS)
        rmSync(path, { force: true });
    } catch {
      // Housekeeping only.
    }
  }
}
