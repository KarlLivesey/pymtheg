// SPDX-License-Identifier: MIT
/**
 * What the second pass answered before an edit and still holds after it. A
 * package's answers depend on the files it is made of (toolchain-made-of.ts)
 * and on those of the packages it is built with. Where all of these are known
 * and none is in a package that changed, an edit leaves them as they were. Anything but a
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
import { madeOf } from "./toolchain-made-of.js";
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
type Route = { key: string; rest: string; linked: readonly string[] };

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
      entry.record.expansions?.unavailable ||
      was.rest !== route.rest ||
      (inputs && inputsFingerprint(inputs) !== then)
    )
      return nothing;
    const now = new Map(sources.map(({ path, hash }) => [path, hash]));
    const changed = [...new Set([...now.keys(), ...Object.keys(was.files)])]
      .filter((path) => now.get(path) !== was.files[path])
      .map((path) => packageOf(builds, path)?.folder);
    if (changed.includes(undefined)) return nothing;
    const touched = new Set(changed);
    const leads = new Set(entry.record.expansions?.leads);
    const made = madeOf(
      builds.map((pkg) =>
        leads.has(pkg.folder) ? { ...pkg, loose: true as const } : pkg,
      ),
      sources,
      route.linked,
    );
    /** Whether all that a package is made of and built with is as it was. */
    const stands = new Map(
      builds.map(({ folder }) => {
        const met = new Set([folder]);
        for (const each of met)
          for (const other of [
            ...(builds.find((pkg) => pkg.folder === each)?.needs ?? [each]),
            ...(made.get(each) ?? []),
          ])
            met.add(other);
        return [
          folder,
          [...met].every((each) => made.get(each) && !touched.has(each)),
        ];
      }),
    );
    const files = new Set(
      [...now.keys()].filter((path) =>
        stands.get(packageOf(builds, path)?.folder ?? "?"),
      ),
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
