// SPDX-License-Identifier: MIT
/**
 * Which files the project's own texts name for a run: a build script, the
 * source in an attribute or a macro call (a macro can read a file while it
 * compiles), a manifest and Cargo's configuration.
 */
import { readFileSync, statSync } from "node:fs";
import { join, posix } from "node:path";
import { isScopeNeutralMacro } from "./macro-rules-tokens.js";
import { attributeRules } from "./parse-attribute-rules.js";
import { readToml, type TomlValue } from "./toml.js";

type Text = { path: string; text?: string | undefined };
export const folderOf = (path: string) =>
  posix.dirname(path).replace(/^\.$/, "");
export const inside = (path: string, folder: string) =>
  folder === "" || path === folder || path.startsWith(`${folder}/`);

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
/** The language's own that read a file. */
const READ_BY_RUST = new Set([
  "cfg_attr",
  "debugger_visualizer",
  "include_bytes",
  "include_str",
  "path",
]);
/**
 * The texts given to an attribute or a macro that can read a file. The parts of
 * a `concat!` are one text; one that starts where a build script writes names
 * no file of the checkout. A build script reads files itself: there every text
 * counts.
 */
export function namedTexts(code: string, script: boolean): string[] {
  const out: string[] = [];
  const open: Open[] = [];
  for (const [token, , attribute, macro] of code.matchAll(TOKEN)) {
    const { reads = script, macro: within, joined } = open.at(-1) ?? {};
    if (attribute !== undefined)
      open.push({
        reads:
          reads ||
          READ_BY_RUST.has(attribute) ||
          !attributeRules.has(attribute),
      });
    else if (macro !== undefined)
      open.push({
        reads: reads || READ_BY_RUST.has(macro) || !isScopeNeutralMacro(macro),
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

/** What is named, as paths of the checkout. */
export interface Named {
  /** Files and folders, whether something is there or not. */
  paths: string[];
  /** By a package's folder, how a file's path in it can end: a macro may look
   * in a folder that it knows itself (`hello.html` in `templates/`). */
  endings: Record<string, string[]>;
}

/** The folders with a manifest, the deepest first. */
const homes = (contexts: readonly Text[]) =>
  contexts
    .filter(({ path }) => posix.basename(path) === "Cargo.toml")
    .map(({ path }) => folderOf(path))
    .sort((a, b) => b.length - a.length);

/** The build scripts, with the files of their modules. */
function scriptFiles(
  sources: readonly { path: string; text: string }[],
  contexts: readonly Text[],
): Set<string> {
  const texts = new Map(sources.map(({ path, text }) => [path, text]));
  const found = new Set<string>();
  const add = (path: string) => {
    const text = texts.get(path);
    if (text === undefined || found.has(path)) return;
    found.add(path);
    const beside = path.replace(/(?:^|\/)[^/]*$/, "");
    const own = path.replace(/(?:\/(?:main|mod))?\.rs$/, "");
    for (const [, name] of text.matchAll(/\bmod\s+(\w+)\s*;/g))
      for (const folder of new Set([beside, own]))
        for (const file of [`${name}.rs`, `${name}/mod.rs`])
          add(posix.join(folder, file));
  };
  for (const { path, text = "" } of contexts) {
    if (posix.basename(path) !== "Cargo.toml") continue;
    add(posix.join(folderOf(path), "build.rs"));
    for (const [, , written] of text.matchAll(
      /\bbuild\s*=\s*(["'])([^"'\n]+\.rs)\1/g,
    ))
      add(posix.join(folderOf(path), written!));
  }
  return found;
}

/** `Named`, while it is put together. */
export interface Names {
  paths: Set<string>;
  endings: Map<string, Set<string>>;
}
/**
 * Adds what the texts in a file of the package `home` name: seen from the
 * file's folder and its package's, and from the root, where a single word is no
 * path. A pattern counts up to its first sign. A package's whole folder, or one
 * around it, says nothing about a file in it.
 */
export function addNames(
  { paths, endings }: Names,
  path: string,
  home: string,
  texts: Iterable<string>,
): void {
  for (const each of texts) {
    const written = each
      .replace(/^cargo::?rerun-if-changed=/, "")
      .replace(/^\$?\{?CARGO_MANIFEST_DIR\}?/, "")
      .replace(/^\/+/, "")
      .replace(/(?:^|\/)[^/]*[*{?[].*$/, "");
    if (!/^[^\\\n<>|":;]{1,300}$/.test(written)) continue;
    let ends = endings.get(home);
    if (!ends) endings.set(home, (ends = new Set()));
    ends.add(written.replace(/^(?:\.\/)+/, ""));
    for (const from of new Set([folderOf(path), home, ""])) {
      if (from === "" && home && !written.includes("/")) continue;
      const at = posix.join(from, written).replace(/\/$/, "");
      if (at !== "." && !at.startsWith("..") && !inside(home, at))
        paths.add(at);
    }
  }
}

/** The texts that a file of data or a template holds, which may be paths. */
export const heldTexts = (text: string): string[] =>
  [
    ...text.matchAll(
      /"([^"\n]{1,300})"|'([^'\n]{1,300})'|^[\s-]*(?:[\w-]+\s*[:=]\s*)?([^\s"'#:=]{1,300})\s*$/gm,
    ),
  ].map((found) => (found[1] ?? found[2] ?? found[3])!);

/** The paths that the source gives to macros and build scripts. */
export function namedIn(
  sources: readonly { path: string; text: string }[],
  contexts: readonly Text[],
): Named {
  const nearest = homes(contexts);
  const scripts = scriptFiles(sources, contexts);
  const names: Names = { paths: new Set(), endings: new Map() };
  for (const { path, text } of sources)
    addNames(
      names,
      path,
      nearest.find((folder) => inside(path, folder)) ?? "",
      namedTexts(text, scripts.has(path)),
    );
  const { paths, endings } = names;
  return {
    paths: [...paths].sort(),
    endings: Object.fromEntries(
      [...endings].sort().map(([home, ends]) => [home, [...ends].sort()]),
    ),
  };
}

function* texts(value: TomlValue | undefined): Generator<string> {
  if (typeof value === "string") yield value;
  else if (value && typeof value === "object")
    for (const each of Object.values(value)) yield* texts(each);
}
/** The files that a Cargo configuration takes in (`include`). */
export const includedConfigs = (text: string): string[] => [
  ...texts(readToml(text)?.include),
];

/** Where a package says no name for it, Cargo asks which of these it has. */
const README = ["README", "README.md", "README.txt"];

/** A file's state, as a key has it. */
export const stateFrom = (info: {
  size: number;
  mtimeMs: number;
  mode: number;
}) => `${info.size} ${info.mtimeMs} ${info.mode & 0o111}`;
export function stateNow(path: string): string {
  const info = statSync(path, { throwIfNoEntry: false });
  return info ? stateFrom(info) : "missing";
}

/**
 * What manifests and Cargo's configuration name in the checkout: `folders`,
 * those with a manifest, also of those that no index captured (Git ignores
 * them, say), of them the `packages` (a workspace's root need be none),,
 * `paths`, and `read`, the files that no index captured with their states.
 */
export function namedByCargo(
  root: string,
  contexts: readonly Text[],
  /** Cargo's configurations there, also those that no index captured. */
  configs: readonly string[],
) {
  const folders = new Set<string>();
  const packages = new Set<string>();
  const paths = new Set<string>();
  const read = new Map<string, string>();
  const seen = new Set<string>();
  const queue = [...contexts.map(({ path }) => path), ...configs];
  const captured = new Map(contexts.map(({ path, text }) => [path, text]));
  for (let path = queue.shift(); path !== undefined; path = queue.shift()) {
    if (seen.has(path) || path.startsWith("..")) continue;
    seen.add(path);
    let text = captured.get(path);
    if (text === undefined)
      try {
        read.set(path, stateNow(join(root, path)));
        text = readFileSync(join(root, path), "utf8");
      } catch {
        continue;
      }
    const folder = folderOf(path);
    const at = (from: string, written: string) =>
      posix.join(from, written.replace(/(?:^|\/)[^/]*[*{?[].*$/, ""));
    if (posix.basename(path) === "Cargo.toml") {
      folders.add(folder);
      if (/^\s*\[?\s*["']?package\b/m.test(text)) packages.add(folder);
      for (const [, , written] of text.matchAll(
        /\bpath\s*=\s*(["'])([^"'\n]+)\1/g,
      ))
        queue.push(posix.join(at(folder, written!), "Cargo.toml"));
      // A folder there is a package's, or that of a member.
      for (const written of texts(readToml(text) ?? undefined))
        if (/^[^\n*{?[]{1,300}\.\w+$/.test(written))
          paths.add(at(folder, written));
      for (const name of README) paths.add(posix.join(folder, name));
      continue;
    }
    // Paths are from the folder that `.cargo` is in; `include` from its own.
    const parsed = readToml(text);
    for (const written of includedConfigs(text)) {
      paths.add(at(folder, written));
      queue.push(at(folder, written));
    }
    for (const written of texts(parsed ?? undefined))
      if (written.length < 300 && !written.startsWith("/"))
        paths.add(at(folderOf(folder), written));
  }
  paths.delete(".");
  return { folders: [...folders], packages, paths: [...paths], read };
}
