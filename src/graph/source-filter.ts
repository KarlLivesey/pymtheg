// SPDX-License-Identifier: MIT
// Which project files the graph reads: Git's ignore rules, read from files
// as Git reads them (no program is run), plus the project's own
// `graph.exclude` patterns. A file Git tracks is never ignored.
import { existsSync, lstatSync, readFileSync, statSync } from "node:fs";
import { homedir } from "node:os";
import { dirname, isAbsolute, join, relative, resolve, sep } from "node:path";

interface Rule {
  /** Folder the pattern is relative to, from the Git work tree root ("" for the root). */
  base: string;
  negate: boolean;
  directoryOnly: boolean;
  /** Matches the path below `base` (anchored) or only its last name. */
  anchored: boolean;
  pattern: RegExp;
}

/** A project's ignore rules and the paths Git tracks. Plain state. */
export interface SourceFilter {
  /** The project root's path inside the Git work tree ("" when they are the same). */
  prefix: string;
  /** The Git work tree root, or null when the project is not in one. */
  gitRoot: string | null;
  /** Global and `.git/info/exclude` rules, then `.gitignore` files above the project. */
  base: Rule[];
  /** `graph.exclude` as written, and as rules; they exclude tracked files too. */
  exclude: readonly string[];
  configured: Rule[];
  /** Each folder's own `.gitignore` rules, read on first use. */
  folders: Map<string, Rule[]>;
  /** The rules that apply inside each folder (its ancestors' and its own,
   * lowest precedence first), built once per folder. */
  chains: Map<string, Rule[]>;
  tracked: Set<string>;
  trackedFolders: Set<string>;
  /** Files that the project's own configs name (`admitNamed`), and the folders
   * above them: taken as tracked ones are, where Git ignores them. */
  named: Set<string>;
  namedFolders: Set<string>;
  /** The names the index had recorded when a watch's filter was loaded, as one
   * text (`watchedSourceFilter`). */
  loadedFor?: string;
}

/** A walk's answer for one entry: skip it, and whether what is below it is ignored. */
export interface EntryDecision {
  skip: boolean;
  ignored: boolean;
}

/** Folders no walk enters, whatever the rules say. */
export const alwaysExcluded: readonly string[] = [
  ".git",
  "node_modules",
  ".pymtheg",
];

/** A walk's decision for one entry named `name` at `path`; no filter keeps everything not always excluded. */
export function walkEntry(
  filter: SourceFilter | undefined,
  path: string,
  name: string,
  folder: boolean,
  parentIgnored: boolean,
): EntryDecision {
  // A linked worktree's `.git` is a file.
  if (name === ".git" || (folder && alwaysExcluded.includes(name)))
    return { skip: true, ignored: true };
  return filter
    ? decideEntry(filter, path, folder, parentIgnored)
    : { skip: false, ignored: false };
}

/** The filter for `root`; `exclude` is the project's `graph.exclude`. */
export function loadSourceFilter(
  root: string,
  exclude: readonly string[] = [],
): SourceFilter {
  const gitRoot = workTreeRoot(root);
  const prefix = gitRoot ? relative(gitRoot, root).split(sep).join("/") : "";
  const filter: SourceFilter = {
    prefix,
    gitRoot,
    base: [],
    exclude,
    configured: exclude.flatMap((line) => parseRule(line, prefix)),
    folders: new Map(),
    chains: new Map(),
    tracked: new Set(),
    trackedFolders: new Set(),
    named: new Set(),
    namedFolders: new Set(),
  };
  if (!gitRoot) return filter;
  const gitDirectory = gitDirectoryOf(gitRoot);
  const common = gitDirectory && commonDirectory(gitDirectory);
  const excludesFile = globalExcludesFile(common);
  if (excludesFile) filter.base.push(...rulesFrom(excludesFile, ""));
  if (common) filter.base.push(...rulesFrom(join(common, "info/exclude"), ""));
  // `.gitignore` files from the work tree root down to the project root.
  const parts = prefix ? prefix.split("/") : [];
  for (let i = 0; i < parts.length; i++) {
    const folder = parts.slice(0, i).join("/");
    filter.base.push(...rulesFrom(join(gitRoot, folder, ".gitignore"), folder));
  }
  if (gitDirectory)
    for (const path of indexPaths(join(gitDirectory, "index"))) {
      if (prefix && !path.startsWith(prefix + "/")) continue;
      // A sparse index lists a whole folder as one entry ending in "/".
      const inside = (prefix ? path.slice(prefix.length + 1) : path).replace(
        /\/$/,
        "/.",
      );
      filter.tracked.add(inside);
      for (const folder of foldersAbove(inside))
        filter.trackedFolders.add(folder);
    }
  return filter;
}
/** `a/b/c` is in `a` and in `a/b`. */
function* foldersAbove(path: string) {
  for (let at = path.indexOf("/"); at > 0; at = path.indexOf("/", at + 1))
    yield path.slice(0, at);
}

/** Of what configs name, what may be taken though Git ignores it: whoever takes
 * or compares names asks here. A config can name any file (`./.env`), and what
 * Git ignores can hold secrets, so it is a `.json` alone. */
export const mayBeNamed = (paths: Iterable<string>): Set<string> =>
  new Set([...paths].filter((path) => path.endsWith(".json")));
/** Has walks take these project-relative paths, and nothing beside them, where
 * Git ignores them. `graph.exclude` still leaves them out. */
export function admitNamed(filter: SourceFilter, paths: Iterable<string>) {
  for (const path of mayBeNamed(paths)) {
    filter.named.add(path);
    for (const folder of foldersAbove(path)) filter.namedFolders.add(folder);
  }
}
/** The same for these paths alone: what the configs name now. */
export function nameOnly(filter: SourceFilter, paths: Iterable<string>) {
  filter.named.clear();
  filter.namedFolders.clear();
  admitNamed(filter, paths);
}
/** The files that a project's captured configs name: those followed, and those
 * that were not there. */
export const namedContexts = (
  contexts: readonly {
    path: string;
    followedBy?: string;
    ignored?: true;
    missingContexts?: string[];
  }[],
): string[] =>
  contexts.flatMap(({ path, followedBy, ignored, missingContexts }) => [
    ...(followedBy || ignored ? [path] : []),
    ...(missingContexts ?? []),
  ]);
/** Whether walks take this path only because a config names it. */
export function takenByName(filter: SourceFilter, path: string): boolean {
  if (!filter.named.has(path)) return false;
  const unnamed = { ...filter, named: NONE, namedFolders: NONE };
  let ignored = false;
  for (const here of [...foldersAbove(path), path]) {
    const decision = decideEntry(unnamed, here, here !== path, ignored);
    if (decision.skip) return true;
    ignored = decision.ignored;
  }
  return false;
}
const NONE: Set<string> = new Set();

/** Whether a walk of the project would take this file: through its folders'
 * rules, and through no link. */
export function walkTakes(
  root: string,
  filter: SourceFilter | undefined,
  path: string,
): boolean {
  const parts = path.split("/");
  let ignored = false;
  for (let at = 1; at <= parts.length; at++) {
    const here = parts.slice(0, at).join("/");
    const folder = at < parts.length;
    const stats = lstatSync(join(root, here), { throwIfNoEntry: false });
    if (!(folder ? stats?.isDirectory() : stats?.isFile())) return false;
    const decision = walkEntry(filter, here, parts[at - 1]!, folder, ignored);
    if (decision.skip) return false;
    ignored = decision.ignored;
  }
  return true;
}

/**
 * Whether two filters were loaded from the same inputs: Git's tracked files,
 * its exclude files and the `.gitignore` files above the project, the files
 * that configs name, and `graph.exclude`. The project's own `.gitignore` files
 * are read on use, so they are not compared; a change to one is a change in the
 * watched tree.
 */
export function sameFilterInputs(
  a: SourceFilter | undefined,
  b: SourceFilter | undefined,
): boolean {
  if (a === b) return true;
  if (!a || !b) return false;
  if (a.prefix !== b.prefix || a.gitRoot !== b.gitRoot) return false;
  if (a.exclude.join("\n") !== b.exclude.join("\n")) return false;
  if (a.base.length !== b.base.length) return false;
  for (let i = 0; i < a.base.length; i++) {
    const x = a.base[i]!;
    const y = b.base[i]!;
    if (
      x.base !== y.base ||
      x.negate !== y.negate ||
      x.directoryOnly !== y.directoryOnly ||
      x.anchored !== y.anchored ||
      x.pattern.source !== y.pattern.source ||
      x.pattern.flags !== y.pattern.flags
    )
      return false;
  }
  if (a.tracked.size !== b.tracked.size) return false;
  for (const path of a.tracked) if (!b.tracked.has(path)) return false;
  if (a.named.size !== b.named.size) return false;
  for (const path of a.named) if (!b.named.has(path)) return false;
  return true;
}

/**
 * Whether a walk takes `path` (project-relative, under `parent`) and, for a
 * folder, whether everything below it is ignored. `parentIgnored` is the
 * parent folder's `ignored`. A tracked file is never skipped, nor is one that a
 * config names; an ignored folder is entered only for those below it.
 */
export function decideEntry(
  filter: SourceFilter,
  path: string,
  folder: boolean,
  parentIgnored: boolean,
): EntryDecision {
  const full = filter.prefix ? `${filter.prefix}/${path}` : path;
  const ignored =
    parentIgnored || lastMatch(gitRules(filter, path), full, folder);
  const tracked = folder
    ? filter.trackedFolders.has(path) || filter.namedFolders.has(path)
    : filter.tracked.has(path) || filter.named.has(path);
  // graph.exclude is the project's own choice: it applies to tracked files too.
  const excluded = lastMatch(filter.configured, full, folder);
  return { skip: excluded || (ignored && !tracked), ignored };
}

/** The patterns a completion is recorded under (its fingerprint). */
export function filterSettings(filter: SourceFilter) {
  return filter.exclude.length ? { exclude: filter.exclude } : {};
}

/** Git's rules for `path`, lowest precedence first: those of the folder
 * it is in. */
function gitRules(filter: SourceFilter, path: string): Rule[] {
  if (!filter.gitRoot) return filter.base;
  const at = path.lastIndexOf("/");
  return folderChain(filter, at < 0 ? "" : path.slice(0, at));
}

/** The rules that apply inside `folder`: the base rules, then each folder's
 * own from the root down to `folder`. */
function folderChain(filter: SourceFilter, folder: string): Rule[] {
  let chain = filter.chains.get(folder);
  if (!chain) {
    const at = folder.lastIndexOf("/");
    const above =
      folder === ""
        ? filter.base
        : folderChain(filter, at < 0 ? "" : folder.slice(0, at));
    const own = folderRules(filter, folder);
    chain = own.length ? [...above, ...own] : above;
    filter.chains.set(folder, chain);
  }
  return chain;
}

/** Whether the last rule matching `full` ignores it (a negated rule re-includes). */
function lastMatch(rules: readonly Rule[], full: string, folder: boolean) {
  let ignored = false;
  for (const rule of rules)
    if (matches(rule, full, folder)) ignored = !rule.negate;
  return ignored;
}

function folderRules(filter: SourceFilter, inside: string): Rule[] {
  let rules = filter.folders.get(inside);
  if (!rules) {
    const base = [filter.prefix, inside].filter(Boolean).join("/");
    rules = rulesFrom(join(filter.gitRoot!, base, ".gitignore"), base);
    filter.folders.set(inside, rules);
  }
  return rules;
}

function matches(rule: Rule, full: string, folder: boolean): boolean {
  if (rule.directoryOnly && !folder) return false;
  if (rule.base && !full.startsWith(rule.base + "/")) return false;
  const below = rule.base ? full.slice(rule.base.length + 1) : full;
  return rule.pattern.test(
    rule.anchored ? below : below.slice(below.lastIndexOf("/") + 1),
  );
}

function rulesFrom(file: string, base: string): Rule[] {
  // Most folders have no ignore file: checked without raising an error.
  if (!existsSync(file)) return [];
  let text: string;
  try {
    text = readFileSync(file, "utf8");
  } catch {
    return [];
  }
  return text.split(/\r?\n/).flatMap((line) => parseRule(line, base));
}

/** One line of gitignore syntax (gitignore(5)) as a rule, or none. */
function parseRule(line: string, base: string): Rule[] {
  // Trailing spaces are dropped unless escaped with a backslash.
  let text = line.replace(/(?<!\\)\s+$/, "");
  if (!text || text.startsWith("#")) return [];
  const negate = text.startsWith("!");
  if (negate || text.startsWith("\\!") || text.startsWith("\\#"))
    text = text.slice(1);
  const directoryOnly = text.endsWith("/");
  if (directoryOnly) text = text.slice(0, -1);
  if (!text) return [];
  const anchored = text.includes("/");
  if (text.startsWith("/")) text = text.slice(1);
  return [{ base, negate, directoryOnly, anchored, pattern: glob(text) }];
}

function glob(text: string): RegExp {
  let out = "";
  for (let i = 0; i < text.length; i++) {
    const c = text[i]!;
    if (c === "*" && text[i + 1] === "*") {
      const before = i === 0 || text[i - 1] === "/";
      const after = i + 2 === text.length || text[i + 2] === "/";
      if (before && after) {
        if (i + 2 === text.length) out += ".*";
        else {
          out += "(?:.*/)?";
          i++; // the slash after `**`
        }
        i++;
        continue;
      }
      out += "[^/]*";
      i++;
    } else if (c === "*") out += "[^/]*";
    else if (c === "?") out += "[^/]";
    else if (c === "\\" && i + 1 < text.length) out += escape(text[++i]!);
    else if (c === "[") {
      const end = text.indexOf("]", i + 2);
      if (end < 0) out += "\\[";
      else {
        let set = text.slice(i + 1, end);
        if (set.startsWith("!")) set = "^" + set.slice(1);
        out += `[${set.replace(/\\/g, "\\\\")}]`;
        i = end;
      }
    } else out += escape(c);
  }
  return new RegExp(`^${out}$`);
}

const escape = (c: string) => c.replace(/[.+^${}()|[\]\\]/g, "\\$&");

/** The nearest folder at or above `start` holding `.git` (a folder or a file). */
function workTreeRoot(start: string): string | null {
  for (let at = resolve(start); ; at = dirname(at)) {
    if (existsSync(join(at, ".git"))) return at;
    if (dirname(at) === at) return null;
  }
}

/** The work tree's Git folder: `.git`, or the folder a `.git` file names. */
function gitDirectoryOf(root: string): string | null {
  const dotGit = join(root, ".git");
  try {
    if (statSync(dotGit).isDirectory()) return dotGit;
    const named = /^gitdir:\s*(.+?)\s*$/m.exec(readFileSync(dotGit, "utf8"));
    return named ? resolve(root, named[1]!) : null;
  } catch {
    return null;
  }
}

/** Where shared files such as `info/exclude` live (a linked worktree's main Git folder). */
function commonDirectory(gitDirectory: string): string {
  try {
    const named = readFileSync(join(gitDirectory, "commondir"), "utf8").trim();
    return resolve(gitDirectory, named);
  } catch {
    return gitDirectory;
  }
}

/** `core.excludesFile` from the system, global and repository configuration, else Git's default. */
function globalExcludesFile(common: string | null): string | null {
  const env = process.env;
  const home = env.HOME || homedir();
  const xdg = env.XDG_CONFIG_HOME || join(home, ".config");
  const files = [
    ...(env.GIT_CONFIG_NOSYSTEM ? [] : ["/etc/gitconfig"]),
    ...(env.GIT_CONFIG_GLOBAL !== undefined
      ? [env.GIT_CONFIG_GLOBAL]
      : [join(xdg, "git/config"), join(home, ".gitconfig")]),
    ...(common ? [join(common, "config")] : []),
  ];
  let value: string | null = null;
  for (const file of files) value = coreExcludesFile(file) ?? value;
  if (value === null) return join(xdg, "git/ignore");
  if (value.startsWith("~/")) return join(home, value.slice(2));
  return isAbsolute(value) ? value : resolve(value);
}

function coreExcludesFile(file: string): string | null {
  let text: string;
  try {
    text = readFileSync(file, "utf8");
  } catch {
    return null;
  }
  let core = false;
  let value: string | null = null;
  for (const raw of text.split(/\r?\n/)) {
    const line = raw.trim();
    const section = /^\[\s*([^\]\s"]+)[^\]]*\]/.exec(line);
    if (section) {
      core = section[1]!.toLowerCase() === "core";
      continue;
    }
    const entry = /^excludesfile\s*=\s*(.*)$/i.exec(line);
    if (core && entry)
      value = entry[1]!.replace(/\s[#;].*$/, "").replace(/^"(.*)"$/, "$1");
  }
  return value;
}

/** The paths in a Git index file (versions 2 to 4), or none when it cannot be read. */
function indexPaths(file: string): string[] {
  let data: Buffer;
  try {
    data = readFileSync(file);
  } catch {
    return [];
  }
  if (data.length < 12 || data.toString("latin1", 0, 4) !== "DIRC") return [];
  const version = data.readUInt32BE(4);
  if (version < 2 || version > 4) return [];
  const count = data.readUInt32BE(8);
  const paths: string[] = [];
  let at = 12;
  let previous: Buffer = Buffer.alloc(0);
  for (let n = 0; n < count; n++) {
    const start = at;
    if (at + 62 > data.length) return paths;
    const flags = data.readUInt16BE(at + 60);
    at += 62;
    if (version >= 3 && flags & 0x4000) at += 2;
    let name: Buffer;
    if (version === 4) {
      let strip = 0;
      let byte: number;
      let shift = 0;
      do {
        byte = data[at++]!;
        strip = shift ? ((strip + 1) << 7) | (byte & 0x7f) : byte & 0x7f;
        shift++;
      } while (byte & 0x80);
      const end = data.indexOf(0, at);
      if (end < 0) return paths;
      name = Buffer.concat([
        previous.subarray(0, previous.length - strip),
        data.subarray(at, end),
      ]);
      at = end + 1;
    } else {
      const end = data.indexOf(0, at);
      if (end < 0) return paths;
      name = data.subarray(at, end);
      // Entries are padded with NULs to a multiple of eight bytes.
      at = start + Math.ceil((end + 1 - start) / 8) * 8;
    }
    previous = name;
    paths.push(name.toString("utf8"));
  }
  return paths;
}
