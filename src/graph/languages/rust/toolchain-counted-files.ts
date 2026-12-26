// SPDX-License-Identifier: MIT
/**
 * The files of the checkout that a run has, and their state: its copy is made
 * from this list and its key is a digest of it, so a run reads nothing that its
 * key does not see. What is left out is missing there, never another answer.
 */
import { existsSync } from "node:fs";
import {
  chmod,
  copyFile,
  mkdir,
  readdir,
  readFile,
  realpath,
  rm,
  stat,
  symlink,
  writeFile,
} from "node:fs/promises";
import { dirname, join, posix, relative, sep } from "node:path";
import { hashParts } from "../../../shared/identity.js";
import { loadSourceFilter, walkEntry } from "../../source-filter.js";
import {
  addNames,
  folderOf,
  heldTexts,
  inside,
  namedByCargo,
  type Named,
  type Names,
  stateFrom,
  stateNow,
} from "./toolchain-named-files.js";
import { skipped } from "./toolchain-run-folder.js";

type Text = { path: string; text?: string | undefined };

/** Rust's and Cargo's own files. */
const OF_RUST =
  /\.rs$|(?:^|\/)(?:Cargo\.(?:toml|lock)|rust-toolchain(?:\.toml)?)$|(?:^|\/)\.cargo(?:\/|$)/;
const CONFIG = /(?:^|\/)\.cargo\/config(?:\.toml)?$/;
/** Where Cargo looks in a package by itself. */
const CARGO_LOOKS_IN = /^(?:src|tests|benches|examples)\//;
/** Kinds that Rust's tools read only where something names the file: other
 * languages' code, pages and texts. */
const ELSEWHERE =
  /\.(?:[cm]?[jt]sx?|vue|svelte|s?css|less|html?|mdx?|markdown|txt|rst|adoc)$/i;

/** Data and templates, which can hold the names of others. */
const HOLDS_NAMES = /\.(?:json5?|toml|ya?ml|html?|txt|xml)$/i;
/** Beside a manifest, those that say nothing of its build: how checks and
 * deployments are set up, and TypeScript's own. */
const OF_OTHERS =
  /(?:\.ya?ml|(?:^|\/)(?:(?:[^/]*[tj]sconfig[^/]*|package|deno)\.jsonc?|[^/]*[.-]lock\.json))$/i;
/** Longer ones are data. */
const MOST_WITH_NAMES = 1024 * 1024;

/** By path: a file's state, `-> place` for a link, `folder` for one named, and
 * `there` for one that Cargo asks for and nobody reads. */
export type CountedFiles = ReadonlyMap<string, string>;
const THERE = "there";
const LINK = "-> ";
const NOWHERE = `${LINK}nowhere`;

const stateOf = async (path: string): Promise<string> =>
  await stat(path).then(stateFrom, () => "missing");

interface Entry {
  path: string;
  /** Git ignores it. */
  ignored: boolean;
}

type Walked = Awaited<ReturnType<typeof walkCheckout>>;
/** Every file, link and folder of the checkout, but those no run has. */
export async function walkCheckout(checkout: string, signal?: AbortSignal) {
  const root = await realpath(checkout);
  const filter = loadSourceFilter(root);
  const files: Entry[] = [];
  const folders: string[] = [];
  const unread: string[] = [];
  const links = new Map<string, Entry & { to: string | undefined }>();
  const walk = async (folder: string, below: boolean): Promise<void> => {
    signal?.throwIfAborted();
    let entries;
    try {
      entries = await readdir(join(root, folder), { withFileTypes: true });
    } catch {
      unread.push(folder);
      return;
    }
    for (const entry of entries) {
      const path = posix.join(folder, entry.name);
      const at = join(root, path);
      const isFolder = entry.isDirectory();
      if (isFolder && skipped(at, entry.name, folder === "")) continue;
      const { ignored } = walkEntry(filter, path, entry.name, isFolder, below);
      const tracked = filter.tracked.has(path);
      if (isFolder) {
        folders.push(path);
        await walk(path, ignored);
      } else if (entry.isSymbolicLink()) {
        const real = await realpath(at).catch(() => undefined);
        const to = real && relative(root, real).split(sep).join("/");
        links.set(path, {
          path,
          ignored: ignored && !tracked,
          to: to === ".." || to?.startsWith("../") ? undefined : to,
        });
      } else if (entry.isFile())
        files.push({ path, ignored: ignored && !tracked });
    }
  };
  await walk("", false);
  return { root, files, folders, links, unread };
}

/** What runs of a project taught about its list. */
export interface KeptList {
  /** What build scripts said they read. */
  declared: string[];
  /** Everything that Git does not ignore, all of Rust's and Cargo's, and what
   * lies beside a manifest: something failed without. */
  wide?: true;
  /** What failed, and with what, where the wide list was no better. */
  tried?: string;
}

/** What a run is made for. */
export interface Asked {
  named: Named;
  list: KeptList;
  /** The captured files with a digest of each. */
  captured: ReadonlyMap<string, string>;
  contexts: readonly Text[];
  /** For a package below the root: the folders of the packages it is built
   * from. Of the rest of the checkout it has what is named, and the Cargo
   * files above them. */
  from?: ReadonlySet<string>;
  /** Folders with only tests, benches and examples of those: nobody who
   * depends on a package compiles them, but its manifest can name them. */
  dev?: readonly string[];
}

/** Whether a file counts, by its path or one that a link gives it. */
function rule(
  { root, files, links }: Walked,
  { named, list, captured, contexts, from }: Asked,
) {
  const configs = [
    ...files.map(({ path }) => path),
    // Behind a link they have no path of their own.
    ...[...links.keys()].flatMap((link) =>
      ["", "/config", "/config.toml"].map((name) => link + name),
    ),
  ].filter((path) => CONFIG.test(path));
  const cargo = namedByCargo(root, contexts, configs);
  const packages = new Set(cargo.folders);
  const names: Names = {
    paths: new Set([...named.paths, ...cargo.paths, ...list.declared]),
    endings: new Map(
      Object.entries(named.endings).map(([home, ends]) => [
        home,
        new Set(ends),
      ]),
    ),
  };
  const { paths, endings } = names;
  const nearest = [...packages].sort((a, b) => b.length - a.length);
  /** Folders of packages that no index captured: what is there counts as if
   * Git did not ignore it. */
  const own = cargo.folders.filter(
    (folder) => !captured.has(posix.join(folder, "Cargo.toml")),
  );
  /** With captured Rust files, or one that a manifest names (`[lib] path`). */
  const withSource = new Set(
    [...captured.keys(), ...cargo.paths]
      .filter((path) => path.endsWith(".rs"))
      .map(folderOf),
  );
  /** Where a package's source is: in a folder that Cargo looks in, beside a
   * manifest or such a file, or below its folder where that is not a
   * package's whole folder. A module can be made there, or a lock, and not kept
   * in Git. */
  const beside = (path: string) => {
    const home = homeOf(path);
    if (
      home !== undefined &&
      CARGO_LOOKS_IN.test(path.slice(home ? home.length + 1 : 0))
    )
      return true;
    let at = folderOf(path);
    if (withSource.has(at) || packages.has(at)) return true;
    for (; at; at = folderOf(at))
      if (withSource.has(at) && !packages.has(at)) return true;
    return false;
  };
  const homeOf = (path: string) =>
    nearest.find((folder) => inside(path, folder));
  /** The path itself, or `within` a folder that is named. */
  const isNamed = (path: string, within = true) => {
    for (let at = path; ; at = folderOf(at)) {
      if (paths.has(at)) return true;
      if (!at || !within) break;
    }
    const home = homeOf(path);
    const ends = home === undefined ? undefined : endings.get(home);
    if (!ends) return false;
    for (let at = home ? home.length + 1 : 0; ; ) {
      if (ends.has(path.slice(at))) return true;
      const next = path.indexOf("/", at);
      if (next < 0) return false;
      at = next + 1;
    }
  };
  const byLinks = new Map<string, Entry[]>();
  for (const { path, ignored, to } of links.values())
    if (to !== undefined)
      byLinks.set(to, [...(byLinks.get(to) ?? []), { path, ignored }]);
  function* pathsOf(
    entry: Entry,
    used: readonly string[] = [],
  ): Generator<Entry> {
    yield entry;
    if (!byLinks.size) return;
    for (let at = entry.path; ; at = folderOf(at)) {
      for (const link of byLinks.get(at) ?? [])
        if (!used.includes(link.path)) {
          const rest = entry.path.slice(at ? at.length + 1 : 0);
          yield* pathsOf({ ...link, path: posix.join(link.path, rest) }, [
            ...used,
            link.path,
          ]);
        }
      if (!at) return;
    }
  }
  const inScope = (path: string) => {
    if (!from) return true;
    const home = homeOf(path);
    if (home !== undefined && from.has(home)) return true;
    const above =
      /^(?:(.*)\/)?(?:\.cargo\/.*|Cargo\.\w+|rust-toolchain.*)$/.exec(path);
    return (
      !!above && [...from].some((folder) => inside(folder, above[1] ?? ""))
    );
  };
  const counts = ({ path, ignored }: Entry) => {
    if (isNamed(path)) return true;
    const left = ignored && !own.some((folder) => inside(path, folder));
    // What lies beside a manifest is often a setting that Git is kept from.
    if (
      list.wide &&
      (!left || OF_RUST.test(path) || packages.has(folderOf(path)))
    )
      return true;
    if (!inScope(path)) return false;
    return OF_RUST.test(path)
      ? !left || path.includes(".cargo/") || beside(path)
      : !left && !ELSEWHERE.test(path);
  };
  /** A tool's configuration lies beside the manifest; that, and a file that is
   * named itself, name others: a folder of pages, a template's base. */
  const follows = ({ path, ignored }: Entry) =>
    !captured.has(path) &&
    HOLDS_NAMES.test(path) &&
    counts({ path, ignored }) &&
    ((cargo.packages.has(folderOf(path)) && !OF_OTHERS.test(path)) ||
      isNamed(path, false));
  return {
    read: cargo.read,
    counts: (entry: Entry) => [...pathsOf(entry)].some(counts),
    isNamed,
    follows,
    follow: (path: string, text: string) =>
      addNames(names, path, homeOf(path) ?? "", heldTexts(text)),
  };
}

/** Which files count, by the names alone, and which were read to say so. */
export interface Choice {
  files: string[];
  /** Those that are named, also without a file in them. */
  folders: string[];
  /** Of `dev`, those that something names. */
  named: string[];
  /** With their states. */
  read: [path: string, state: string][];
}
export async function chooseFiles(
  walked: Walked,
  asked: Asked,
): Promise<Choice> {
  const { root, files, folders } = walked;
  const { counts, isNamed, follows, follow, read } = rule(walked, asked);
  const followed = new Set<string>();
  for (let more = true; more; ) {
    more = false;
    for (const entry of files) {
      if (followed.has(entry.path) || !follows(entry)) continue;
      followed.add(entry.path);
      more = true;
      const at = join(root, entry.path);
      read.set(entry.path, stateNow(at));
      try {
        if ((await stat(at)).size <= MOST_WITH_NAMES)
          follow(entry.path, await readFile(at, "utf8"));
      } catch {
        // Its state says so.
      }
    }
  }
  const chosen = files.filter(counts).map(({ path }) => path);
  return {
    files: chosen,
    folders: folders.filter((folder) => isNamed(folder)),
    named: chosen.filter(
      (path) => asked.dev?.some((dir) => inside(path, dir)) && isNamed(path),
    ),
    read: [...read],
  };
}

/** The files that a run has, each with its state now. */
export async function countedFiles(
  { root, links, unread }: Walked,
  choice: Choice,
  { captured, dev = [] }: Pick<Asked, "captured" | "dev">,
  signal?: AbortSignal,
): Promise<CountedFiles> {
  const found = new Map<string, string>();
  for (const folder of choice.folders) found.set(`${folder}/`, "folder");
  for (const folder of unread) found.set(`${folder}/`, "unreadable");
  for (const { path, to } of links.values())
    found.set(path, to === undefined ? NOWHERE : `${LINK}${to}`);
  const named = new Set(choice.named);
  const { files } = choice;
  for (let at = 0; at < files.length; at += 256) {
    signal?.throwIfAborted();
    await Promise.all(
      files.slice(at, at + 256).map(async (path) => {
        const known = captured.get(path);
        if (known === undefined)
          return found.set(path, await stateOf(join(root, path)));
        const there = !named.has(path) && dev.some((dir) => inside(path, dir));
        return found.set(path, there ? THERE : `captured ${known}`);
      }),
    );
  }
  return found;
}
export const digestOf = (files: CountedFiles): string =>
  hashParts(...[...files].map((each) => each.join("\0")).sort());

/**
 * Puts them in a run's copy, in the place of those of the run `before`: files
 * its owner can write, the captured ones with the texts of the index; a link as
 * one inside the copy, none where it leads out of the checkout.
 */
export async function copyCounted(
  checkout: string,
  files: CountedFiles,
  texts: ReadonlyMap<string, string>,
  to: string,
  before: CountedFiles = new Map(),
  signal?: AbortSignal,
): Promise<void> {
  const root = await realpath(checkout);
  for (const [path, state] of before)
    if (files.get(path) !== state && !path.endsWith("/"))
      await rm(join(to, path), { force: true });
  await mkdir(to, { recursive: true, mode: 0o700 });
  const made = new Set<string>();
  const folder = async (path: string) => {
    if (made.has(path)) return;
    made.add(path);
    await mkdir(path, { recursive: true, mode: 0o700 });
  };
  const copyOne = async (path: string, state: string) => {
    const target = join(to, path);
    if (state === "folder") await folder(target);
    if (path.endsWith("/") || state === NOWHERE || state === "missing") return;
    await folder(dirname(target));
    if (state.startsWith(LINK)) {
      const there = join(to, state.slice(LINK.length));
      return symlink(relative(dirname(target), there) || ".", target);
    }
    const text = texts.get(path);
    if (text !== undefined) return writeFile(target, text);
    const source = join(root, path);
    try {
      const { mode } = await stat(source);
      await copyFile(source, target);
      await chmod(target, 0o600 | (mode & 0o111));
    } catch {
      // Gone or unreadable since: the list made after the run says so.
    }
  };
  for (const [path, state] of files) {
    signal?.throwIfAborted();
    if (before.get(path) !== state) await copyOne(path, state);
  }
}

/** Whether the files that a run copied are as they were in its list. */
export async function stillCounted(
  checkout: string,
  files: CountedFiles,
  signal?: AbortSignal,
): Promise<boolean> {
  const root = await realpath(checkout);
  for (const [path, state] of files) {
    signal?.throwIfAborted();
    if (/^\d/.test(state) && (await stateOf(join(root, path))) !== state)
      return false;
  }
  return true;
}

/** Of the paths that build scripts say they read, those with files that a run
 * has not. */
export async function leftOut(
  checkout: string,
  files: CountedFiles,
  declared: Iterable<string>,
): Promise<string[]> {
  const root = await realpath(checkout);
  const out: string[] = [];
  let all: string[] | undefined;
  for (const path of declared) {
    if (files.has(path) || !existsSync(join(root, path))) continue;
    all ??= (await walkCheckout(root)).files.map((each) => each.path);
    if (all.some((file) => inside(file, path) && !files.has(file)))
      out.push(path);
  }
  return out;
}
