// SPDX-License-Identifier: MIT
/**
 * What a package's crates are made of besides the Rust files in its folder:
 * files of other packages that a module path, an `include!`, a build script
 * or a target of its manifest names. Where one of these cannot be read
 * exactly the package's files are not known, and nothing that rests on them
 * outlives an edit (toolchain-kept.ts).
 */
import { readdir, readFile } from "node:fs/promises";
import { posix, resolve } from "node:path";
import { rerunIfChanged } from "./toolchain-cargo-run.js";
import { packageOf } from "./toolchain-inactive.js";
import type { PackageBuilds } from "./toolchain-project-file.js";

const INCLUDE = /\binclude\s*!\s*[([{]\s*/g;
const LITERAL = /^(?:"([^"\\]*)"|r(#*)"(.*?)"\2)\s*,?\s*[)\]}]/s;
const IN_FOLDER =
  /^concat\s*!\s*[([{]\s*env\s*!\s*[([{]\s*"(CARGO_MANIFEST_DIR|OUT_DIR)"\s*[)\]}]\s*,\s*"([^"\\]*)"\s*,?\s*[)\]}]/s;
/** `include` by another name, which its calls do not show. */
const RENAMED = /\buse\s[^;]*\binclude\b[^;]*;/;
/** A `path` attribute, and its value where that is written out. */
const PATH =
  /(?:#\s*\[|\bcfg_attr\s*\([^\]]*?,)\s*path\s*=\s*(?:"([^"\\]*)"|r(#*)"(.*?)"\2)?/gs;
/** What `//` and `"` can stand in: strings, characters and comments. */
const TOKEN =
  /\br(#*)"(.*?)"\1|"((?:[^"\\]|\\.)*)"|'(?:[^'\\]|\\.)'|\/\/[^\n]*|\/\*.*?\*\//gs;
const MODULE = /\bmod\s+(?:r#)?(\w+)\s*;/g;

/** A file's text without its comments, and the strings in it. */
function codeOf(text: string): { code: string; strings: string[] } {
  const strings: string[] = [];
  const code = text.replace(TOKEN, (token, _marks, raw?: string, plain?) => {
    const string = raw ?? (plain as string | undefined);
    if (string !== undefined) strings.push(string);
    return /^\/[/*]/.test(token) ? " " : token;
  });
  return { code, strings };
}

/** The checkout's Rust files, to find those a text names. */
function filesNamed(
  builds: readonly PackageBuilds[],
  paths: readonly string[],
) {
  /** Files and folders by their last name. */
  const known = new Map<string, Set<string>>();
  for (const path of paths)
    for (let at = path; at !== "."; at = posix.dirname(at)) {
      const name = posix.basename(at);
      const same = known.get(name) ?? new Set<string>();
      if (same.has(at)) break;
      known.set(name, same.add(at));
    }
  const has = (at: string) =>
    at === "." || !!known.get(posix.basename(at))?.has(at);
  /** The packages with a file at or below this path. */
  const owners = (at: string) =>
    builds.filter(
      (pkg) =>
        at === "." ||
        pkg.folder.startsWith(`${at}/`) ||
        pkg === packageOf(builds, `${at}/`),
    );
  /**
   * Whose files a written path can be from these folders; or else, `anywhere`,
   * from any: a module's own folder can be one that no file names.
   */
  return (
    written: string,
    from: readonly string[],
    anywhere = false,
  ): PackageBuilds[] => {
    const exact = from
      .map((folder) => posix.join(folder || ".", written))
      .filter(has);
    const end = posix.normalize(written).replace(/^(?:\.*\/)+/, "");
    const found =
      exact.length || !anywhere
        ? exact
        : [...(known.get(posix.basename(end)) ?? [])].filter(
            (at) => at === end || at.endsWith(`/${end}`),
          );
    return found.flatMap(owners);
  };
}

/**
 * The folders of the packages that each package has files of, by its own
 * folder; undefined for one whose files are not known.
 */
export function madeOf(
  builds: readonly PackageBuilds[],
  sources: readonly { path: string; text: string }[],
  /** Links to folders: what lies behind one is listed nowhere. */
  linked: readonly string[],
): Map<string, Set<string> | undefined> {
  const named = filesNamed(
    builds,
    sources.map(({ path }) => path),
  );
  const made = new Map<string, Set<string> | undefined>();
  for (const { folder, loose, reads, on, off } of builds) {
    if (loose || !reads) continue;
    const others = new Set<string>();
    for (const path of [...reads, ...on, ...off])
      for (const other of named(path, [""])) others.add(other.folder);
    made.set(folder, others);
  }
  for (const path of linked)
    made.set(packageOf(builds, path)?.folder ?? "", undefined);
  for (const { path, text: written } of sources) {
    const pkg = packageOf(builds, path);
    const others = pkg && made.get(pkg.folder);
    if (!others) continue;
    const { code: text, strings } = codeOf(written);
    const from = [posix.dirname(path), pkg.folder, ""];
    /** Whether a path the compiler reads is one of the files known here. */
    const reads = (written: string | undefined) => {
      const files = written === undefined ? [] : named(written, from, true);
      for (const { folder } of files) others.add(folder);
      return files.length > 0;
    };
    const exact =
      !RENAMED.test(text) &&
      [...text.matchAll(PATH)].every(([, plain, , raw]) =>
        reads(plain ?? raw),
      ) &&
      [...text.matchAll(INCLUDE)].every(({ 0: head, index }) => {
        const rest = text.slice(index + head.length, index + 4096);
        const literal = LITERAL.exec(rest);
        const [, base, below] = IN_FOLDER.exec(rest) ?? [];
        // One that is no Rust file is an input of the whole run.
        const written = literal?.[1] ?? literal?.[3] ?? below;
        return (
          base === "OUT_DIR" ||
          (written !== undefined &&
            (!written.endsWith(".rs") || reads(written)))
        );
      });
    if (!exact) {
      made.set(pkg.folder, undefined);
      continue;
    }
    // A macro may read a file it is given the path of.
    for (const string of strings)
      if (/\/|\.rs$/.test(string))
        for (const { folder } of named(string, from)) others.add(folder);
    // A package can lie where this one's modules do.
    const modules = new Set([...text.matchAll(MODULE)].map(([, name]) => name));
    if (modules.size)
      for (const { folder } of builds)
        if (
          folder !== pkg.folder &&
          (pkg.folder === "" || folder.startsWith(`${pkg.folder}/`)) &&
          folder
            .slice(pkg.folder ? pkg.folder.length + 1 : 0)
            .split("/")
            .some((name) => modules.has(name))
        )
          others.add(folder);
  }
  return made;
}

/**
 * What a build script named as its input inside the project, and whether the
 * code it made leads back there by itself.
 */
export async function scriptReads(
  outDir: string,
  folder: string,
  /** A path in the project, or undefined. */
  within: (path: string) => string | undefined,
  project: readonly string[],
): Promise<{ reads: string[]; loose: boolean }> {
  const printed = await readFile(resolve(outDir, "../output"), "utf8");
  const reads = rerunIfChanged(printed).flatMap(
    (path) => within(resolve(folder, path)) ?? [],
  );
  for (const name of await readdir(outDir, { recursive: true })) {
    if (!name.endsWith(".rs")) continue;
    const text = await readFile(resolve(outDir, name), "utf8");
    if (text.includes("../") || project.some((path) => text.includes(path)))
      return { reads, loose: true };
  }
  return { reads, loose: false };
}
