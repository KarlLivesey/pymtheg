// SPDX-License-Identifier: MIT
// The run's capture of the tree: claims, read sources and context files, and
// the C-62 check that the capture is still the tree on disk.
import { readdirSync, readFileSync } from "node:fs";
import {
  alwaysExcluded,
  admitNamed,
  namedContexts,
  nameOnly,
  takenByName,
  walkEntry,
  walkTakes,
  type SourceFilter,
} from "./source-filter.js";
import { readdir, readFile } from "node:fs/promises";
import { join } from "node:path";
import { compare, contentHash } from "./identity.js";
import type { IndexReport } from "./indexer.js";
import { message, needsContext, ownsContext } from "./indexer-common.js";
import { claimLanguage, type LanguageRegistry } from "./registry.js";
import { graphSourceDecoder, sourceEncodingError } from "./source-encoding.js";
import type { ContextFile, GraphStorage, LanguageModule } from "./types.js";
import { count, stage } from "./work.js";

/** Each walked path's claiming module; unclaimed and failed claims are reported. */
export function claimPaths(
  paths: readonly string[],
  registry: LanguageRegistry,
  report: IndexReport,
): Map<string, LanguageModule> {
  const claims = new Map<string, LanguageModule>();
  for (const path of paths) {
    report.discovered++;
    let module;
    try {
      module = claimLanguage(registry, path);
    } catch (error) {
      report.failed.push(path);
      report.errors.push({ path, message: message(error) });
      continue;
    }
    if (module) {
      claims.set(path, module);
      report.claimed++;
    } else if (!registry.modules.some((module) => needsContext(module, path)))
      report.unclaimed.push(path);
  }
  return claims;
}

/**
 * Directories never walked: Git, dependency installs, other indexes and the
 * project's own Pymtheg storage are never source.
 */
export const excludedDirectories = (extra: readonly string[] = []) =>
  new Set([...alwaysExcluded, ...extra]);

/**
 * Every file under `root` the filter keeps (Git's ignore rules and
 * `graph.exclude`), in walk order; links are reported, never followed.
 */
export async function walkFiles(
  root: string,
  excluded: ReadonlySet<string>,
  options: {
    excludeFiles?: readonly string[] | undefined;
    onSymlink?: (path: string) => void;
    filter?: SourceFilter | undefined;
  } = {},
): Promise<string[]> {
  const paths: string[] = [];
  async function walk(directory: string, ignored = false): Promise<void> {
    const entries = await readdir(join(root, directory), {
      withFileTypes: true,
    });
    for (const entry of entries.sort((a, b) => compare(a.name, b.name))) {
      const path = directory ? `${directory}/${entry.name}` : entry.name;
      if (entry.isSymbolicLink()) {
        options.onSymlink?.(path);
        continue;
      }
      const folder = entry.isDirectory();
      const decision = walkEntry(
        options.filter,
        path,
        entry.name,
        folder,
        ignored,
      );
      if (decision.skip) continue;
      if (folder) {
        if (!excluded.has(entry.name)) await walk(path, decision.ignored);
      } else if (entry.isFile() && !options.excludeFiles?.includes(path))
        paths.push(path);
    }
  }
  await walk("");
  return paths;
}

export interface SourceCapture {
  captures: Map<string, ContextFile>;
  /**
   * C-85: captures whose complete bytes were read and hashed but could not be
   * decoded, with the failure each was given. Decoding is deterministic, so
   * the same bytes always fail the same way. A read error (no bytes, no hash)
   * is never one of these.
   */
  undecodable: Map<string, string>;
  contexts: ContextFile[];
}

/** Reads, hashes and decodes every claimed source and context file. */
export async function captureSources(
  root: string,
  /** What the walk took. A file that a context names and Git ignores is added,
   * and admitted to `filter` for the walks after this one. */
  paths: string[],
  registry: LanguageRegistry,
  claims: ReadonlyMap<string, LanguageModule>,
  report: IndexReport,
  filter?: SourceFilter,
  /**
   * Auto-sync: the hash of a claimed file the run keeps unchanged without
   * reading it, from a live inventory (its capture has no text).
   */
  unread?: (path: string, module: LanguageModule) => string | undefined,
): Promise<SourceCapture> {
  const captures = new Map<string, ContextFile>();
  const undecodable = new Map<string, string>();
  const contexts: ContextFile[] = [];
  const read = async (path: string, utf16: boolean): Promise<ContextFile> => {
    let hash = "";
    let text = "";
    let diagnostic: string | undefined;
    try {
      const bytes = await stage("index.read", () => readFile(join(root, path)));
      count("index.filesRead");
      count("index.bytesRead", bytes.length);
      hash = await stage("index.hash", () => contentHash(bytes));
      try {
        text = graphSourceDecoder(bytes, utf16).decode(bytes);
      } catch {
        const failed = sourceEncodingError(utf16);
        undecodable.set(path, failed);
        throw Error(failed);
      }
    } catch (error) {
      diagnostic = message(error);
      // Bytes that do not decode are the file's content (C-85): a named
      // failure, as a syntax error is, not an error of the run that would
      // keep every run from completing. A read error is the run's.
      if (!undecodable.has(path))
        report.errors.push({ path, message: diagnostic });
    }
    return {
      path,
      text,
      hash,
      status: diagnostic ? "failed" : "clean",
      diagnostics: diagnostic ? [{ message: diagnostic }] : [],
    };
  };
  /** Taken by a walk that knew an earlier run's names: they are looked for as
   * in a first run, so that both record the same. */
  const byName = new Set(
    filter ? paths.filter((path) => takenByName(filter, path)) : [],
  );
  for (const path of paths) {
    if (byName.has(path)) continue;
    const claim = claims.get(path);
    const context = registry.modules.some((module) =>
      needsContext(module, path),
    );
    if (!claim && !context) continue;
    const hash = !context && claim ? unread?.(path, claim) : undefined;
    const capture =
      hash !== undefined
        ? { path, text: "", hash, status: "clean" as const, diagnostics: [] }
        : await read(path, !context && claim?.utf16Source === true);
    captures.set(path, capture);
    if (context) contexts.push(capture);
  }
  // Context files that captured context names (a config's `extends`),
  // until no module names a further walked, uncaptured, unclaimed file.
  const walked = new Set(paths);
  const missing = new Map<ContextFile, Set<string>>();
  const looked = new Set<string>();
  const remember = (from: ContextFile, path: string) => {
    const paths = missing.get(from) ?? new Set<string>();
    paths.add(path);
    missing.set(from, paths);
  };
  for (const module of registry.modules) {
    if (!module.followContexts) continue;
    for (;;) {
      const own = contexts.filter((file) => ownsContext(module, file));
      const named = module.followContexts(own, walked, remember);
      if (filter && takeNamed()) continue;
      const next = [...new Set(named)]
        .filter(
          (path) =>
            walked.has(path) && !captures.has(path) && !claims.has(path),
        )
        .sort(compare);
      if (!next.length) break;
      for (const path of next) {
        const capture: ContextFile = await read(path, false);
        // One that a walk takes by its name is a context like any other.
        if (needsContext(module, path)) capture.ignored = true;
        else capture.followedBy = module.id;
        captures.set(path, capture);
        contexts.push(capture);
      }
    }
  }
  for (const [file, named] of missing) {
    const absent = [...named].filter((path) => !walked.has(path));
    if (absent.length) file.missingContexts = absent.sort(compare);
  }
  contexts.sort((a, b) => compare(a.path, b.path));
  if (filter) {
    // Not named any more: no walk takes it from here on.
    for (const path of byName)
      if (!captures.has(path)) paths.splice(paths.indexOf(path), 1);
    nameOnly(filter, namedContexts(contexts));
    paths.sort(compare);
  }
  return { captures, undecodable, contexts };

  /** Adds to the walk what contexts name and Git alone keeps from it. */
  function takeNamed(): boolean {
    let found = false;
    for (const named of missing.values())
      for (const path of named) {
        if (looked.has(path)) continue;
        looked.add(path);
        if (walked.has(path)) continue;
        admitNamed(filter!, [path]);
        if (!filter!.named.has(path) || !walkTakes(root, filter, path))
          continue;
        walked.add(path);
        paths.push(path);
        found = true;
      }
    return found;
  }
}

/** The context paths whose capture differs from the stored one, sorted. */
export function changedContextPaths(
  oldContexts: readonly ContextFile[],
  contexts: readonly ContextFile[],
  unfinished: boolean,
): string[] {
  const oldContextByPath = new Map(
    oldContexts
      .filter((file) => !file.dependency)
      .map((file) => [file.path, file]),
  );
  const contextByPath = new Map(contexts.map((file) => [file.path, file]));
  return [
    ...new Set([
      ...oldContextByPath.keys(),
      ...contexts.map((file) => file.path),
    ]),
  ]
    .filter(
      (path) =>
        unfinished ||
        JSON.stringify(oldContextByPath.get(path)) !==
          JSON.stringify(contextByPath.get(path)),
    )
    .sort(compare);
}

/** How the run walked the tree, for the C-62 walk check. */
export interface WalkScope {
  root: string;
  excluded: ReadonlySet<string>;
  filter: SourceFilter | undefined;
  excludeFiles: readonly string[] | undefined;
  paths: readonly string[];
  /**
   * Auto-sync: whether the live inventory the paths came from still stands,
   * in place of walking the tree again.
   */
  current?: () => boolean;
}

/**
 * C-62: before its first write publishes anything, under that write's
 * lock, the run checks that its capture is still the tree on disk: the
 * same walk, and the same text for every file it writes and every context
 * file. Another run, even one that wrote nothing because it found the tree
 * current, may have seen a newer tree than this run captured; then this
 * run writes nothing. A run that writes nothing never checks.
 */
export function verifyCapture(
  store: GraphStorage,
  registry: LanguageRegistry,
  walked: WalkScope,
  /** The paths of the files the run writes. */
  written: readonly string[],
  captures: ReadonlyMap<string, ContextFile>,
  contexts: readonly ContextFile[],
): void {
  const { root } = walked;
  // Only paths a module claims or reads as context can change what the
  // run writes: a file of no module (a store kept in the tree, its
  // journal) may come and go.
  const named = new Set(contexts.flatMap((file) => file.missingContexts ?? []));
  const relevant = (path: string): boolean => {
    if (named.has(path) || captures.get(path)?.followedBy) return true;
    try {
      if (claimLanguage(registry, path)) return true;
    } catch {
      return true;
    }
    return registry.modules.some((module) => needsContext(module, path));
  };
  const expected = new Map<string, string>();
  for (const path of written)
    expected.set(path, captures.get(path)?.hash ?? "");
  for (const file of contexts) expected.set(file.path, file.hash);
  store.verifyIndexCapture?.(
    () =>
      (walked.current
        ? walked.current()
        : sameWalk(
            root,
            walked.excluded,
            walked.filter,
            walked.excludeFiles,
            walked.paths,
            relevant,
          )) &&
      [...expected].every(([path, hash]) => {
        let now = "";
        try {
          const bytes = readFileSync(join(root, path));
          count("index.verifiedFiles");
          count("index.verifiedBytes", bytes.length);
          now = contentHash(bytes);
        } catch {
          // Unreadable now, as a failed capture is: its hash is "".
        }
        return now === hash;
      }),
    // A tree it was handed is the same on every try.
    !!walked.current,
  );
}

/**
 * C-62: whether the tree's relevant files are still the ones the run walked,
 * walked as the run walked it (synchronously: this runs under a write lock).
 */
function sameWalk(
  root: string,
  excluded: ReadonlySet<string>,
  filter: SourceFilter | undefined,
  excludeFiles: readonly string[] | undefined,
  walked: readonly string[],
  relevant: (path: string) => boolean,
): boolean {
  const paths = walked.filter(relevant);
  const found: string[] = [];
  const walk = (directory: string, ignored = false): void => {
    // C-62 (Opus review): the walk again, under the write lock, counted.
    count("index.verifiedDirectories");
    const entries = readdirSync(join(root, directory), { withFileTypes: true });
    for (const entry of entries) {
      count("index.verifiedEntries");
      const path = directory ? `${directory}/${entry.name}` : entry.name;
      if (entry.isSymbolicLink()) continue;
      const folder = entry.isDirectory();
      const decision = walkEntry(filter, path, entry.name, folder, ignored);
      if (decision.skip) continue;
      if (folder) {
        if (!excluded.has(entry.name)) walk(path, decision.ignored);
      } else if (entry.isFile() && !excludeFiles?.includes(path))
        found.push(path);
    }
  };
  try {
    walk("");
  } catch {
    return false;
  }
  const kept = found.filter(relevant).sort(compare);
  return (
    kept.length === paths.length &&
    kept.every((path, index) => path === paths[index])
  );
}
