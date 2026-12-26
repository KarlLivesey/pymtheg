// SPDX-License-Identifier: MIT
/**
 * What a package below the root is built from, of the checkout: its own folder
 * and those of the packages it names by path, each with what its code names.
 */
import { readdirSync, statSync } from "node:fs";
import { join, posix } from "node:path";
import { hashParts } from "../../../shared/identity.js";
import {
  chooseFiles,
  countedFiles,
  digestOf,
  walkCheckout,
  type KeptList,
} from "./toolchain-counted-files.js";
import type { Counted } from "./toolchain-list.js";
import { folderOf, inside, namedIn } from "./toolchain-named-files.js";
import { readToml, table, type TomlTable } from "./toml.js";

/** The folders of the packages that these depend on by path, to the last one.
 * A manifest that cannot be read is one that names nothing. */
function builtFrom(
  first: readonly string[],
  manifests: ReadonlyMap<string, string>,
): Set<string> {
  const read = new Map<string, TomlTable | undefined>();
  const manifest = (folder: string) => {
    if (!read.has(folder))
      read.set(folder, readToml(manifests.get(folder) ?? "") ?? undefined);
    return read.get(folder);
  };
  /** The workspace's own table, whose dependencies a member takes over. */
  const workspace = (folder: string) => {
    for (let at = folder; ; at = folderOf(at)) {
      const own = table(manifest(at)?.workspace);
      if (own) return { at, dependencies: table(own.dependencies) };
      if (!at) return undefined;
    }
  };
  const found = new Set<string>();
  const queue = [...first];
  const add = (from: string, dependency: TomlTable | undefined) => {
    if (typeof dependency?.path === "string")
      queue.push(posix.join(from, dependency.path).replace(/^\.$/, ""));
  };
  for (let folder = queue.shift(); folder !== undefined; ) {
    if (!found.has(folder) && !folder.startsWith("..")) {
      found.add(folder);
      const shared = workspace(folder);
      const visit = (at: TomlTable | undefined, name?: string) => {
        if (!at) return;
        if (name && at.workspace === true)
          add(shared?.at ?? "", table(shared?.dependencies?.[name]));
        add(folder!, at);
        for (const [key, value] of Object.entries(at)) visit(table(value), key);
      };
      visit(manifest(folder));
    }
    folder = queue.shift();
  }
  return found;
}

/** A captured file of the checkout. */
interface Captured {
  path: string;
  text: string;
}

/** Says for the folders of one pass what their runs have of the checkout. */
export function openCounted(
  root: string,
  files: readonly Captured[],
  dev: readonly string[],
) {
  const isCargo = ({ path }: Captured) => !path.endsWith(".rs");
  const contexts = files.filter(isCargo);
  const captured = new Map(
    files.map(({ path, text }) => [path, hashParts(text)]),
  );
  const manifests = new Map(
    contexts
      .filter(({ path }) => posix.basename(path) === "Cargo.toml")
      .map(({ path, text }) => [folderOf(path), text]),
  );
  const nearest = [...manifests.keys()].sort((a, b) => b.length - a.length);
  const homes = new Map(
    files.map(({ path }) => [
      path,
      nearest.find((folder) => inside(path, folder)),
    ]),
  );
  let walked: ReturnType<typeof walkCheckout> | undefined;
  return async (
    dir: string,
    list: KeptList,
    signal?: AbortSignal,
  ): Promise<Counted> => {
    const from = builtFrom(
      nearest.filter((folder) => inside(folder, dir)),
      manifests,
    );
    const sources = files.filter(
      (file) => !isCargo(file) && from.has(homes.get(file.path) ?? "\0"),
    );
    const named = namedIn(sources, contexts);
    const there = await (walked ??= walkCheckout(root, signal));
    const asked = {
      named,
      list,
      captured,
      contexts,
      from,
      dev: dev.filter((each) => !inside(each, dir)),
    };
    const choice = await chooseFiles(there, asked);
    const counted = await countedFiles(there, choice, asked, signal);
    return { files: counted, digest: digestOf(counted) };
  };
}

/** What a run changed in the copy: every file by its size and last change. */
export function copyState(folder: string, but: string): string {
  const all: string[] = [];
  const walk = (dir: string) => {
    for (const entry of readdirSync(dir, { withFileTypes: true })) {
      const at = join(dir, entry.name);
      if (entry.isDirectory()) walk(at);
      else if (at !== but) {
        const info = statSync(at, { throwIfNoEntry: false });
        all.push(`${at}\0${info?.size}\0${info?.ctimeMs}`);
      }
    }
  };
  walk(folder);
  return hashParts(...all.sort());
}
