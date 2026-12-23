// SPDX-License-Identifier: MIT
// Which files of other languages a Rust build may read. Any project file can
// be an input of a build script or an `include!`, so the route's key holds
// them all but for those that another language owns: of these only the ones
// that a run names here count. What cannot be read exactly makes all of them
// count. A procedural macro that reads one without telling Cargo is not seen,
// by Cargo either.
import { readFile, realpath } from "node:fs/promises";
import {
  dirname,
  isAbsolute,
  join,
  posix,
  relative,
  resolve,
  sep,
} from "node:path";
import { cargoArtifacts } from "./cargo-units.js";
import type { Metadata } from "./toolchain-cargo.js";
import { rerunIfChanged } from "./toolchain-cargo-run.js";

/** Project files that another language owns, with their size and time. */
export type OtherFiles = ReadonlyMap<string, string>;

/** Every file of the project: something a build reads is not known. */
const ALL = [""];

/** A comment's start, or a whole string or character; a quote alone is one
 * that does not end. */
const PIECE =
  /\/\/[^\n]*|\/\*|\b(?:r|br|cr)(#*)"[^]*?"\1|"(?:[^"\\]|\\[^])*"|'(?:[^'\\]|\\(?:u\{[^}]*\}|x..|[^]))'|"/gu;
const NAMED = /\binclude_(?:str|bytes)\b|\binclude\s*!/;
/**
 * A source without its comments. Undefined where it does not read to its end,
 * or where a string names one of the macros: that is code for another place.
 */
function code(text: string): string | undefined {
  let out = "";
  let from = 0;
  PIECE.lastIndex = 0;
  for (let piece; (piece = PIECE.exec(text)); ) {
    const [found] = piece;
    if (found === '"') return undefined;
    if (!found.startsWith("/")) {
      if (NAMED.test(found)) return undefined;
      continue;
    }
    out += text.slice(from, piece.index) + " ";
    if (found === "/*") {
      const mark = /\/\*|\*\//g;
      mark.lastIndex = PIECE.lastIndex;
      for (let depth = 1; depth; ) {
        const next = mark.exec(text);
        if (!next) return undefined;
        depth += next[0] === "/*" ? 1 : -1;
      }
      PIECE.lastIndex = mark.lastIndex;
    }
    from = PIECE.lastIndex;
  }
  return out + text.slice(from);
}

const spaced = (...parts: string[]) =>
  new RegExp(parts.join(String.raw`\s*`), "y");
const OPEN = String.raw`[([{]`;
const CLOSE = String.raw`,?\s*[)\]}]`;
const TEXT = String.raw`"([^"\\]*)"`;
const MACRO = [String.raw`include(?:_str|_bytes)?`, "!", OPEN];
const LITERAL = spaced(...MACRO, `(?:${TEXT}|r"([^"]*)"|r#"([^]*?)"#)`, CLOSE);
const FOLDER = ["concat", "!", OPEN, "env", "!", OPEN];
const IN_PACKAGE = spaced(
  ...[...MACRO, ...FOLDER, '"CARGO_MANIFEST_DIR"', CLOSE, ","],
  ...[TEXT, CLOSE, CLOSE],
);
const IN_OUT_DIR = spaced(...MACRO, ...FOLDER, '"OUT_DIR"', CLOSE, ",");
/** Where a source names one of the three macros, called or not. */
const MENTION =
  /\binclude_(?:str|bytes)\b|\binclude\b(?=\s*!)|\buse\b[^;]*?(?:::|[{,])\s*include\b/g;

/**
 * The names of the files that a source includes; undefined where one cannot
 * be read: anything but one literal, alone or below `CARGO_MANIFEST_DIR`. The
 * folder is not asked: a macro's code reads from the folder of its caller,
 * and a shared source belongs to several packages. What lies in `OUT_DIR` was
 * made by a build script, whose own inputs count.
 */
export function included(source: string): string[] | undefined {
  if (!source.includes("include")) return [];
  const text = code(source);
  if (text === undefined) return undefined;
  const found: string[] = [];
  const at = (pattern: RegExp, index: number) => {
    pattern.lastIndex = index;
    return pattern.exec(text);
  };
  for (const { index } of text.matchAll(MENTION)) {
    if (at(IN_OUT_DIR, index)) continue;
    const exact = at(LITERAL, index) ?? at(IN_PACKAGE, index);
    const path = exact?.slice(1).find((one) => one !== undefined);
    // The code of an included file is seen only where it is a source.
    const isCode = /^include\s*!/.test(text.slice(index));
    if (!path || (isCode && !path.endsWith(".rs"))) return undefined;
    found.push(posix.basename(path));
  }
  return found;
}

/** Where a path leads, through the links on the way, also when its end is
 * not there yet. */
async function real(path: string): Promise<string> {
  try {
    return await realpath(path);
  } catch {
    const parent = dirname(path);
    return parent === path
      ? path
      : join(await real(parent), relative(parent, path));
  }
}

/**
 * The project paths (a file or a folder, there or not; "" for all, and a
 * file's name in any folder) whose files of other languages this run's answers
 * rest on: those that a source includes, and those that a build script names with `rerun-if-changed`, or
 * its package's folder when it names none.
 */
export async function pathsRead(run: {
  metadata: Metadata | undefined;
  /** The project's folder, and the run's copy of it. */
  root: string;
  project: string;
  target: string;
  sources: readonly { path: string; text: string }[];
}): Promise<string[]> {
  if (!run.metadata) return ALL;
  const bases = [run.project, run.root];
  for (const base of [...bases]) bases.push(await real(base));
  const inProject = (path: string) =>
    bases
      .map((base) => relative(base, path))
      .find(
        (at) => at !== ".." && !at.startsWith(`..${sep}`) && !isAbsolute(at),
      )
      ?.split(sep)
      .join("/");
  const found = new Set<string>();
  /** A path as written, and where it leads. */
  const add = async (path: string) => {
    for (const one of [path, await real(path)]) {
      const at = inProject(one);
      if (at !== undefined) found.add(at);
    }
  };
  const { outputs } = await cargoArtifacts(run.target);
  for (const { name, manifest_path, targets } of run.metadata.packages) {
    const folder = manifest_path && dirname(manifest_path);
    if (!folder || inProject(folder) === undefined) continue;
    if (!targets.some(({ kind }) => kind.includes("custom-build"))) continue;
    const own = outputs.filter((output) => output.name === name);
    if (!own.length) return ALL;
    for (const { output } of own) {
      const said = await readFile(output, "utf8").catch(() => undefined);
      if (said === undefined) return ALL;
      const named = rerunIfChanged(said);
      if (!named.length) await add(folder);
      for (const path of named) await add(resolve(folder, path));
    }
  }
  for (const { text } of run.sources) {
    const names = included(text);
    if (!names) return ALL;
    for (const name of names) found.add(anywhere(name));
  }
  return [...found].sort();
}

/** A file of this name in any folder; some file systems ignore its case. */
const anywhere = (name: string) => `*/${name.toLowerCase()}`;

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
    .filter(
      ([path]) => counts(path) || read.has(anywhere(posix.basename(path))),
    )
    .map(([path, state]) => `${path}\u0000${state}`)
    .sort();
}
