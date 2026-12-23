// SPDX-License-Identifier: MIT
// Which files of other languages a Rust build may read. Any project file can
// be an input of a build script or an `include!`, so the route's key holds
// them all but for those that another language owns: of these only the ones
// named here count, as Cargo would build again for them alone. A procedural
// macro that reads one without telling Cargo is not seen, by Cargo either.
import { readFile } from "node:fs/promises";
import { isAbsolute, posix, relative, resolve, sep } from "node:path";
import { cargoArtifacts } from "./cargo-units.js";
import type { Metadata } from "./toolchain-cargo.js";
import { rerunIfChanged } from "./toolchain-cargo-run.js";

/** Project files that another language owns, with their size and time. */
export type OtherFiles = ReadonlyMap<string, string>;

const INCLUDE = /\binclude(?:_str|_bytes)?\s*!\s*[([{]\s*/g;
const LITERAL = /^(?:"([^"\\]*)"|r(#*)"(.*?)"\2)\s*,?\s*[)\]}]/s;
const IN_FOLDER =
  /^concat\s*!\s*[([{]\s*env\s*!\s*[([{]\s*"(CARGO_MANIFEST_DIR|OUT_DIR)"\s*[)\]}]\s*,\s*"([^"\\]*)"\s*,?\s*[)\]}]/s;

/**
 * The project paths that a source file includes, by the macros' form: its
 * whole package where a path cannot be read. What lies in `OUT_DIR` was made
 * by a build script, whose own inputs count.
 */
function included(file: { path: string; text: string }, folder: string) {
  return [...file.text.matchAll(INCLUDE)].flatMap(({ 0: head, index }) => {
    const rest = file.text.slice(index + head.length, index + 4096);
    const literal = LITERAL.exec(rest);
    const path = literal?.[1] ?? literal?.[3];
    if (path !== undefined && !isAbsolute(path))
      return [posix.join(posix.dirname(file.path), path)];
    const [, base, below] = IN_FOLDER.exec(rest) ?? [];
    if (base === "OUT_DIR") return [];
    return [base ? posix.join(folder || ".", below!) : folder];
  });
}

/**
 * The project paths (a file or a folder, there or not; "" for all) whose
 * files of other languages this run's answers rest on: those that a source
 * includes, and those that a build script names with `rerun-if-changed`, or
 * its whole package when it names none.
 */
export async function pathsRead(run: {
  metadata: Metadata | undefined;
  /** The run's copy of the project, as Cargo may name it. */
  copies: readonly string[];
  target: string;
  sources: readonly { path: string; text: string }[];
}): Promise<string[]> {
  const inProject = (path: string) =>
    run.copies
      .map((copy) => relative(copy, path))
      .find(
        (at) => at !== ".." && !at.startsWith(`..${sep}`) && !isAbsolute(at),
      )
      ?.split(sep)
      .join("/");
  const found = new Set<string>();
  const { outputs } = await cargoArtifacts(run.target);
  const folders: string[] = [];
  for (const { name, manifest_path, targets } of run.metadata?.packages ?? []) {
    const manifest = manifest_path && inProject(manifest_path);
    if (!manifest) continue;
    const folder = posix.join(manifest, "..");
    folders.push(folder === "." ? "" : folder);
    if (!targets.some(({ kind }) => kind.includes("custom-build"))) continue;
    const named: string[] = [];
    for (const output of outputs.filter((one) => one.name === name))
      named.push(
        ...rerunIfChanged(
          await readFile(output.output, "utf8").catch(() => ""),
        ),
      );
    if (!named.length) found.add(folder);
    for (const path of named) {
      const at = inProject(resolve(manifest_path, "..", path));
      if (at !== undefined) found.add(at);
    }
  }
  const byDepth = folders.sort((a, b) => b.length - a.length);
  for (const file of run.sources)
    for (const path of included(
      file,
      byDepth.find((dir) => !dir || file.path.startsWith(`${dir}/`)) ?? "",
    ))
      found.add(path);
  return [...found].map((path) => (path === "." ? "" : path)).sort();
}

/** The state of the files of other languages at or below `paths`. */
export function statesRead(
  paths: readonly string[],
  others: OtherFiles,
): string[] {
  const read = new Set(paths);
  const counts = (path: string): boolean =>
    read.has(path) ||
    (path !== "" && counts(path.slice(0, Math.max(0, path.lastIndexOf("/")))));
  return [...others]
    .filter(([path]) => counts(path))
    .map(([path, state]) => `${path}\u0000${state}`)
    .sort();
}
