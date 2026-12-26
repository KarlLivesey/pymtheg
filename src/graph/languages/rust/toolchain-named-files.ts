// SPDX-License-Identifier: MIT
/**
 * Which files a run can read that the index did not capture. Rust and Cargo
 * files count wherever they lie (ignored by Git, or left out by the settings),
 * and all in a package's folder: a build script that names none depends on them
 * by Cargo's rule. Of the others (a web application beside the crates) only
 * those that something names: a build script, or the source in an attribute or
 * a macro call, where a macro can read them while it compiles. Another edit
 * there leaves the run's answers as they are.
 */
import { readdir, readFile, realpath, stat } from "node:fs/promises";
import { join, posix, relative, sep } from "node:path";
import { hashParts } from "../../../shared/identity.js";
import { isScopeNeutralMacro } from "./macro-rules-tokens.js";
import { attributeRules } from "./parse-attribute-rules.js";
import { skipped } from "./toolchain-run-folder.js";

type Text = { path: string; text?: string | undefined };
const folderOf = (path: string) => posix.dirname(path).replace(/^\.$/, "");
const inside = (path: string, folder: string) =>
  folder === "" || path === folder || path.startsWith(`${folder}/`);

/** The folders of the packages. One whose manifest cannot be read is one. */
export const packageFolders = (contexts: readonly Text[]): string[] =>
  contexts.flatMap(({ path, text }) =>
    posix.basename(path) === "Cargo.toml" &&
    (text === undefined || /^\s*\[?\s*["']?package\b/m.test(text))
      ? [folderOf(path)]
      : [],
  );
/** Whether a package's folder holds a path; without a package any does. */
export const inPackage = (path: string, packages: readonly string[]) =>
  !packages.length || packages.some((folder) => inside(path, folder));

// A comment, a text, a character, an attribute's or a macro's opening bracket
// after its name, any other bracket.
const TOKEN =
  /\/\/[^\n]*|\/\*[\s\S]*?\*\/|b?r(#*)"[\s\S]*?"\1|b?"(?:\\[\s\S]|[^"\\])*"|b?'(?:\\[^']+|[^'\\])'|#!?\s*\[\s*([\w:]+)|([A-Za-z_]\w*)\s*!\s*[([{]|[([{]|[)\]}]/g;
/** A bracket that is open. */
interface Open {
  /** It is in a macro that can read a file. */
  reads: boolean;
  /** The macro it belongs to. */
  macro?: string | undefined;
  /** What the `concat!` that it is in has put together so far. */
  joined?: { text: string; elsewhere: boolean } | undefined;
}
/**
 * The texts given to a macro that can read a file. The language's own can only
 * read Rust code (`include!`), whose path counts too: what `include_str!` gives
 * is a text whatever is in the file. The parts of a `concat!` are one text; one
 * that starts where a build script writes names no file of the checkout.
 * A build script reads files itself, and says so only when it comes to its end:
 * there every text counts.
 */
function namedTexts(code: string, script: boolean): string[] {
  const out: string[] = [];
  const open: Open[] = [];
  for (const [token, , attribute, macro] of code.matchAll(TOKEN)) {
    const { reads = script, macro: within, joined } = open.at(-1) ?? {};
    if (attribute !== undefined)
      // `cfg_attr` holds attributes of any kind.
      open.push({
        reads:
          reads || attribute === "cfg_attr" || !attributeRules.has(attribute),
      });
    else if (macro !== undefined)
      open.push({
        reads: reads || !isScopeNeutralMacro(macro),
        macro,
        joined:
          macro === "concat" && !joined
            ? { text: "", elsewhere: false }
            : joined,
      });
    else if (/^[([{]$/.test(token)) open.push({ reads, joined });
    else if (/^[)\]}]$/.test(token)) {
      open.pop();
      if (reads && joined && !joined.elsewhere && !open.at(-1)?.joined)
        out.push(joined.text);
    } else if (reads && /^b?r?#*"/.test(token)) {
      const text = token.replace(/^b?r?#*"|"#*$/g, "");
      if (within === "env") {
        if (joined) joined.elsewhere ||= text !== "CARGO_MANIFEST_DIR";
      } else if (joined) joined.text += text;
      else out.push(text);
    }
  }
  return out;
}

/**
 * The paths outside every package's folder that macros are given, whether they
 * exist or not: seen from the file's folder and its package's, and from the
 * root, where a single word is no path. A pattern counts up to its first sign.
 */
export function namedOutside(
  sources: readonly { path: string; text: string }[],
  packages: readonly string[],
): string[] {
  if (!packages.length || packages.includes("")) return [];
  const nearest = [...packages].sort((a, b) => b.length - a.length);
  const named = new Set<string>();
  for (const { path, text } of sources) {
    const home = nearest.find((folder) => inside(path, folder)) ?? "";
    for (const each of namedTexts(text, posix.basename(path) === "build.rs")) {
      const written = each
        .replace(/^cargo::?rerun-if-changed=/, "")
        .replace(/^\$?\{?CARGO_MANIFEST_DIR\}?/, "")
        .replace(/^\/+/, "")
        .replace(/(?:^|\/)[^/]*[*{?[].*$/, "");
      if (!/^[\w.$/@+-]{1,300}$/.test(written)) continue;
      for (const from of [folderOf(path), home, ""]) {
        if (!written.includes(from === "" ? "/" : "..")) continue;
        const at = posix.join(from, written).replace(/\/$/, "");
        if (
          at !== "." &&
          !at.startsWith("..") &&
          !inPackage(at, packages) &&
          !KEPT_BY_TOOLS.test(at)
        )
          named.add(at);
      }
    }
  }
  return [...named].sort();
}

/** What Git and the tools keep there, which no listing has: a commit alone
 * changes no answer. */
export const KEPT_BY_TOOLS =
  /(?:^|\/)(?:\.git|\.pymtheg|node_modules)(?:\/|$)|^target(?:\/|$)/;

/** A Rust or Cargo file, by its path. */
const OF_THE_BUILD =
  /\.rs$|(?:^|\/)(?:Cargo\.(?:toml|lock)|\.cargo\/config(?:\.toml)?|rust-toolchain(?:\.toml)?)$/;

/**
 * The files of the checkout below `from` with the state of each, by their real
 * paths. All of them, or outside the folders of `packages` those of the build
 * alone; one with a manifest that no index captured is a package as well. A
 * link in a folder that counts is followed, each folder once; one out of the
 * checkout is not, as a run's copy has none.
 */
export async function filesThere(
  root: string,
  from = "",
  packages?: readonly string[],
  captured: ReadonlySet<string> = new Set(),
  signal?: AbortSignal,
): Promise<Map<string, string>> {
  const found = new Map<string, string>();
  const base = await realpath(root);
  /** The folders read, and whether all in them counted. */
  const read = new Map<string, boolean>();
  const add = async (path: string, all: boolean) => {
    if (captured.has(path) || !(all || OF_THE_BUILD.test(path))) return;
    try {
      const { size, mtimeMs } = await stat(join(base, path));
      found.set(path, `${size} ${mtimeMs}`);
    } catch {
      found.set(path, "missing");
    }
  };
  const enter = async (folder: string, all: boolean): Promise<void> => {
    const name = posix.basename(folder);
    if (!folder || !skipped(join(base, folder), name, name === folder))
      await walk(folder, all);
  };
  const follow = async (path: string) => {
    const real = await realpath(join(base, path)).catch(() => undefined);
    const at = real && relative(base, real).split(sep).join("/");
    if (at === undefined || at === ".." || at.startsWith("../")) {
      found.set(path, "leads nowhere");
      return;
    }
    found.set(`${path} ->`, at);
    if ((await stat(real!)).isDirectory()) await enter(at, true);
    else await add(at, true);
  };
  const walk = async (folder: string, over: boolean): Promise<void> => {
    signal?.throwIfAborted();
    let entries;
    try {
      entries = await readdir(join(base, folder), { withFileTypes: true });
    } catch {
      found.set(`${folder}/`, "unreadable");
      return;
    }
    const manifest = posix.join(folder, "Cargo.toml");
    const all =
      over ||
      !packages?.length ||
      packages.includes(folder) ||
      (!captured.has(manifest) &&
        entries.some((entry) => entry.name === "Cargo.toml"));
    if (read.get(folder) || (read.has(folder) && !all)) return;
    read.set(folder, all);
    const at = (entry: { name: string }) => posix.join(folder, entry.name);
    // Together: a package can hold ten thousands of files for its tests.
    await Promise.all(
      entries
        .filter((entry) => !entry.isDirectory() && !entry.isSymbolicLink())
        .map((entry) => add(at(entry), all)),
    );
    for (const entry of entries)
      if (entry.isDirectory()) await enter(at(entry), all);
      else if (entry.isSymbolicLink())
        if (all || entry.name === ".cargo" || OF_THE_BUILD.test(at(entry)))
          await follow(at(entry));
  };
  const first = await stat(join(base, from)).catch(() => undefined);
  if (!first) found.set(from, "missing");
  else {
    const real = relative(base, await realpath(join(base, from)));
    const at = real.split(sep).join("/");
    if (at !== from) found.set(`${from} ->`, at);
    if (at === ".." || at.startsWith("../")) return found;
    if (first.isDirectory()) await enter(at, !packages);
    else await add(at, true);
  }
  return found;
}
const digest = (files: ReadonlyMap<string, string>) =>
  hashParts(...[...files].map((each) => each.join("\0")).sort());

/** What stands at these paths of the checkout, a folder with all in it. */
export const namedState = async (
  root: string,
  named: readonly string[],
): Promise<string> =>
  hashParts(
    ...(await Promise.all(
      named.map(async (path) => digest(await filesThere(root, path))),
    )),
  );
/** The same of what a run can read without a word of it. */
export const listing = async (
  root: string,
  captured: ReadonlySet<string>,
  packages: readonly string[],
  signal?: AbortSignal,
): Promise<string> =>
  digest(await filesThere(root, "", packages, captured, signal));

/** The packages' folders and the Rust files that no index captured, from every
 * file of the checkout. */
export async function uncaptured(
  root: string,
  contexts: readonly Text[],
  sources: readonly Text[],
  files: ReadonlyMap<string, string>,
) {
  const captured = new Set([...contexts, ...sources].map(({ path }) => path));
  const left = [...files.keys()].filter(
    (path) => !path.endsWith("->") && !captured.has(path),
  );
  const packages = packageFolders(contexts);
  const more = left
    .filter((path) => posix.basename(path) === "Cargo.toml")
    .map(folderOf);
  const others: { path: string; text: string }[] = [];
  for (const path of left.filter((each) => each.endsWith(".rs")))
    others.push({
      path,
      text: await readFile(join(root, path), "utf8").catch(() => ""),
    });
  return { packages: packages.length ? [...packages, ...more] : [], others };
}

/** Whether a file at or below these paths is not as it was in `before`, which
 * has every file of the checkout. */
export async function changedSince(
  root: string,
  named: readonly string[],
  before: ReadonlyMap<string, string>,
): Promise<boolean> {
  for (const path of named) {
    const now = await filesThere(root, path);
    const at = now.get(`${path} ->`) ?? path;
    for (const [file, state] of now)
      if (!file.endsWith("->") && (before.get(file) ?? "missing") !== state)
        return true;
    for (const file of before.keys())
      if (!file.endsWith("->") && inside(file, at) && !now.has(file))
        return true;
  }
  return false;
}
