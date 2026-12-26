// SPDX-License-Identifier: MIT
/**
 * Which files that are neither Rust nor Cargo's a run can read. All in a
 * package's folder count: a build script that names none depends on them by
 * Cargo's rule. Of the others (a web application beside the crates) only those
 * that something names: a build script, or the source in an attribute or a
 * macro call, where a macro can read them while it compiles. Another edit
 * there leaves the run's answers as they are.
 */
import { lstatSync, readdirSync, statSync } from "node:fs";
import { join, posix } from "node:path";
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
    (text === undefined || /^\s*\[\s*package\s*\]/m.test(text))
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
 */
function macroTexts(code: string): string[] {
  const out: string[] = [];
  const open: Open[] = [];
  for (const [token, , attribute, macro] of code.matchAll(TOKEN)) {
    const { reads = false, macro: within, joined } = open.at(-1) ?? {};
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
    for (const each of macroTexts(text)) {
      const written = each
        .replace(/^\$?\{?CARGO_MANIFEST_DIR\}?/, "")
        .replace(/^\/+/, "")
        .replace(/(?:^|\/)[^/]*[*{?[].*$/, "");
      if (!/^[\w.$/@+-]{1,300}$/.test(written)) continue;
      for (const from of [folderOf(path), home, ""]) {
        if (!written.includes(from === "" ? "/" : "..")) continue;
        const at = posix.join(from, written).replace(/\/$/, "");
        if (at !== "." && !at.startsWith("..") && !inPackage(at, packages))
          named.add(at);
      }
    }
  }
  return [...named].sort();
}

/** What stands at these paths of the checkout, a folder with all in it. */
export function namedState(root: string, named: readonly string[]): string {
  const lines: string[] = [];
  const read = (path: string, name: string) => {
    const info = statSync(join(root, path), { throwIfNoEntry: false });
    if (!info) lines.push(`${path}\0absent`);
    // A linked folder is not entered: it can lead back here.
    else if (
      !info.isDirectory() ||
      lstatSync(join(root, path)).isSymbolicLink()
    )
      lines.push(`${path}\0${info.size}\0${info.mtimeMs}`);
    else if (!skipped(join(root, path), name, path === name))
      try {
        for (const each of readdirSync(join(root, path)).sort())
          read(`${path}/${each}`, each);
      } catch {
        lines.push(`${path}\0unreadable`);
      }
  };
  for (const path of named) read(path, posix.basename(path));
  return hashParts(...lines);
}
