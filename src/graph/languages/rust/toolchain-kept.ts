// SPDX-License-Identifier: MIT
/**
 * What the second pass answered before an edit and still holds after it. A
 * package's answers depend on its own files and on those of the packages it
 * is built with, so an edit leaves the others as they were. Anything but a
 * Rust file's text that changed (a manifest, the lockfile, a file a build
 * script reads, the tools) keeps nothing.
 */
import { readdir, readFile, stat, writeFile } from "node:fs/promises";
import { join } from "node:path";
import {
  inputsFingerprint,
  readAnalyzerCache,
  type RunControls,
} from "./toolchain-cache.js";
import { packageOf } from "./toolchain-inactive.js";
import {
  indexStem,
  keptDocuments,
  keptIndex,
  type AnalyzerRun,
} from "./toolchain.js";

interface Snapshot {
  /** Everything the pass depends on but the Rust files (`routeKey`). */
  rest: string;
  /** Each Rust file's hash. */
  files: Record<string, string>;
  /** Items the two passes disagreed about: no answer names one of them. */
  differs: string[];
}
type Sources = readonly { path: string; hash: string; text: string }[];
type Route = { key: string; rest: string };

/** Notes what a finished pass was made of, beside its index. */
export async function noteSnapshot(
  workDir: string,
  route: Route,
  controls: RunControls,
  sources: Sources,
  differs: Iterable<string>,
): Promise<void> {
  const snapshot: Snapshot = {
    rest: route.rest,
    files: Object.fromEntries(sources.map(({ path, hash }) => [path, hash])),
    differs: [...differs],
  };
  await writeFile(
    `${indexStem(workDir, route.key, controls)}.kept`,
    JSON.stringify(snapshot),
  );
}

/** Code of a file outside its package, which its folder does not tell. */
const FROM_OUTSIDE = /\b(?:path\s*=|include\s*!)[^;\]]*\.\.\//;

/**
 * The newest pass before this edit, and the files whose answers it still
 * gives; undefined when there was none.
 */
export async function passBeforeEdit(
  workDir: string,
  route: Route,
  controls: RunControls,
  sources: Sources,
  signal?: AbortSignal,
): Promise<
  { run?: AnalyzerRun; files: Set<string>; differs: string[] } | undefined
> {
  const kind = indexStem("", "", controls).slice("scip-".length);
  const known: { stem: string; time: number }[] = [];
  for (const name of await readdir(workDir))
    if (/^scip-[0-9a-f]{32}/.test(name) && name.slice(37) === `${kind}.kept`)
      known.push({
        stem: join(workDir, name.slice(0, -".kept".length)),
        time: (await stat(join(workDir, name))).mtimeMs,
      });
  const newest = known.sort((a, b) => b.time - a.time)[0];
  if (!newest) return undefined;
  const nothing = { files: new Set<string>(), differs: [] };
  try {
    const was = JSON.parse(
      await readFile(`${newest.stem}.kept`, "utf8"),
    ) as Snapshot;
    const entry = await readAnalyzerCache(newest.stem, true, signal, controls);
    const builds = entry?.record.builds;
    const { inputs, inputsFingerprint: then } = entry?.record ?? {};
    if (
      !builds ||
      was.rest !== route.rest ||
      (inputs && inputsFingerprint(inputs) !== then)
    )
      return nothing;
    const now = new Map(sources.map(({ path, hash }) => [path, hash]));
    const changed = [...new Set([...now.keys(), ...Object.keys(was.files)])]
      .filter((path) => now.get(path) !== was.files[path])
      .concat(
        sources.flatMap(({ path, text }) =>
          FROM_OUTSIDE.test(text) ? [path] : [],
        ),
      );
    const touched = new Set(
      changed.map((path) => packageOf(builds, path)?.folder),
    );
    if (touched.has(undefined)) return nothing;
    const files = new Set(
      [...now.keys()].filter((path) => {
        const pkg = packageOf(builds, path);
        return (
          pkg?.needs &&
          ![pkg.folder, ...pkg.needs].some((folder) => touched.has(folder))
        );
      }),
    );
    if (!files.size) return nothing;
    const documents = keptDocuments(entry).filter(({ path }) =>
      files.has(path),
    );
    return {
      run: { ...keptIndex(entry), documents, key: route.key },
      files,
      differs: was.differs,
    };
  } catch {
    signal?.throwIfAborted();
    // Unreadable, or another process is writing it: nothing is kept.
    return nothing;
  }
}
