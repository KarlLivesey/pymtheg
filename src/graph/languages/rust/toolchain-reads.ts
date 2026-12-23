// SPDX-License-Identifier: MIT
// Which files of other languages a Rust build may read. Any project file can
// be an input of a build script or an `include!`, so the route's key holds
// them all but for those that another language owns: of these only the ones
// that a run names here count. What cannot be read exactly makes all of them
// count. A procedural macro that reads one without telling Cargo is not seen,
// by Cargo either.
import { readdir, readFile, realpath } from "node:fs/promises";
import {
  basename,
  dirname,
  isAbsolute,
  join,
  relative,
  resolve,
  sep,
} from "node:path";
import { cargoArtifacts, depInfoFiles } from "./cargo-units.js";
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
const CALLED = /\binclude\s*!/;
/**
 * A source without its comments. Undefined where it does not read to its end,
 * or where a string calls `include!`: that is code for another place.
 */
function code(text: string): string | undefined {
  let out = "";
  let from = 0;
  PIECE.lastIndex = 0;
  for (let piece; (piece = PIECE.exec(text)); ) {
    const [found] = piece;
    if (found === '"') return undefined;
    if (!found.startsWith("/")) {
      if (CALLED.test(found)) return undefined;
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

const spaced = (...parts: string[]) => parts.join(String.raw`\s*`);
const OPEN = String.raw`[([{]`;
const CLOSE = String.raw`,?\s*[)\]}]`;
const SOURCE = String.raw`"[^"\\]*\.rs"`;
const IN_FOLDER = ["concat", "!", OPEN, "env", "!", OPEN];
const READABLE = new RegExp(
  spaced(
    ...["include", "!", OPEN],
    `(?:${[
      spaced(String.raw`(?:${SOURCE}|r"[^"]*\.rs")`, CLOSE),
      spaced(
        ...IN_FOLDER,
        '"CARGO_MANIFEST_DIR"',
        CLOSE,
        ",",
        SOURCE,
        CLOSE,
        CLOSE,
      ),
      spaced(...IN_FOLDER, '"OUT_DIR"', CLOSE, ","),
    ].join("|")})`,
  ),
  "y",
);
/** Where a source calls `include!` or gives it another name. */
const MENTION =
  /\binclude\b(?=\s*!)|\buse\b[\w\s:{},*#]*?(?:::|[{,])\s*(?:r#)?include\b/g;

/**
 * Whether what a source includes as code is Rust source, which the key holds,
 * or lies in `OUT_DIR`: made by a build script, whose own inputs count. Code
 * of another kind may include more, which is not seen.
 */
export function includesSources(source: string): boolean {
  if (!source.includes("include")) return true;
  const text = code(source);
  if (text === undefined) return false;
  return [...text.matchAll(MENTION)].every(({ index }) => {
    READABLE.lastIndex = index;
    return READABLE.test(text);
  });
}

/** A library or program as rustc names it, but for its ending. */
const ARTIFACT =
  /^(?:lib)?(.+-[0-9a-f]{16})(?:\.(?:rlib|rmeta|so|dylib|dll|exe))?$/;

/**
 * The files that rustc read for what it compiled into `target`, by its own
 * records: sources, and whatever `include_str!` and `include_bytes!` read,
 * however they were called. Only what runs during the build is compiled
 * there, now or in an earlier run. Undefined where a record is missing.
 */
async function recordedReads(target: string): Promise<string[] | undefined> {
  const read = new Set<string>();
  const entries = await readdir(target, {
    recursive: true,
    withFileTypes: true,
  });
  const files = new Set(
    entries
      .filter((entry) => entry.isFile())
      .map((entry) => join(entry.parentPath, entry.name)),
  );
  for (const file of files) {
    if (file.endsWith(".d")) {
      const named = depInfoFiles(file);
      if (!named) return undefined;
      for (const one of named) read.add(one);
      continue;
    }
    const made = ARTIFACT.exec(basename(file))?.[1];
    if (made && !files.has(join(dirname(file), `${made}.d`))) return undefined;
  }
  return [...read];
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
 * The project paths (a file or a folder, there or not; "" for all) whose
 * files of other languages this run's answers rest on: what rustc read for
 * the code that runs during the build, and what a build script names with
 * `rerun-if-changed`, or its package's folder when it names nothing. In other
 * code an included text is data, and no name or type depends on it.
 */
export async function pathsRead(run: {
  metadata: Metadata | undefined;
  /** The project's folder, and the run's copy of it. */
  root: string;
  project: string;
  target: string;
  sources: readonly { text: string }[];
  others: OtherFiles;
}): Promise<string[]> {
  if (!run.metadata) return ALL;
  if (!run.sources.every(({ text }) => includesSources(text))) return ALL;
  const recorded = await recordedReads(run.target).catch(() => undefined);
  if (!recorded) return ALL;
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
  const places = async (path: string) =>
    [path, await real(path)].map(inProject).filter((at) => at !== undefined);
  const add = async (path: string) => {
    for (const at of await places(path)) found.add(at);
  };
  // rustc names a file from the workspace's folder, or in full.
  const workspace = run.metadata.workspace_root ?? run.project;
  for (const file of recorded) {
    const path = resolve(workspace, file);
    if (inProject(path) === undefined) continue;
    for (const at of await places(path)) if (run.others.has(at)) found.add(at);
  }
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
  return [...found].sort();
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
