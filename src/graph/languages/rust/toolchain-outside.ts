// SPDX-License-Identifier: MIT
/**
 * What a run reads outside the checkout, where it lies: no list can leave
 * something out there, so the key has all of it. The folders of path
 * dependencies, with what their links lead to and their source names beside
 * them, and Cargo's configurations with those they take in.
 */
import { createHash, randomUUID } from "node:crypto";
import {
  existsSync,
  lstatSync,
  readdirSync,
  readFileSync,
  readlinkSync,
  realpathSync,
  statSync,
} from "node:fs";
import { dirname, isAbsolute, join, relative, resolve } from "node:path";
import { includedConfigs, namedTexts } from "./toolchain-named-files.js";

/** A folder with more is not looked through for every query: its state is
 * never the same, and no kept answer is used. */
const MOST = 200_000;

const below = (path: string, folder: string) => {
  const at = relative(folder, path);
  return !at.startsWith("..") && !isAbsolute(at);
};

/**
 * A folder outside the checkout as the key sees it: every file's path, size and
 * time, and the content hash of its Rust and Cargo files, as the checkout's own
 * files enter the key. What Git and Cargo keep there is skipped.
 */
export function folderListing(root: string): string {
  const hash = createHash("sha256");
  const listed = new Set<string>();
  let count = 0;
  const visit = (path: string, at: string, name = "", top = false): void => {
    const info = lstatSync(path, { throwIfNoEntry: false });
    if (++count > MOST) return;
    if (!info) hash.update(`${at}\0absent\n`);
    else if (info.isSymbolicLink()) {
      let real: string | undefined;
      try {
        hash.update(`${at}\0link\0${readlinkSync(path)}\n`);
        real = realpathSync(path);
      } catch {
        hash.update(`${at}\0leads nowhere\n`);
      }
      if (real !== undefined && ![...listed].some((each) => below(real, each)))
        visit(real, `${at}/`);
    } else if (info.isDirectory()) {
      if (name === ".git" || (top && name === "target")) return;
      if (existsSync(join(path, "CACHEDIR.TAG")) || listed.has(path)) return;
      listed.add(path);
      let names: string[] = [];
      try {
        names = readdirSync(path).sort();
      } catch {
        hash.update(`${at}\0unreadable\n`);
      }
      for (const each of names)
        visit(join(path, each), at ? `${at}/${each}` : each, each, at === "");
    } else if (info.isFile()) file(path, at, info);
  };
  const file = (
    path: string,
    at: string,
    info: { size: number; mtimeMs: number },
  ) => {
    let content = "";
    if (/\.(rs|toml|lock)$/.test(path))
      try {
        const bytes = readFileSync(path);
        content = createHash("sha256").update(bytes).digest("hex");
        if (path.endsWith(".rs")) beside(path, bytes.toString("utf8"));
      } catch {
        content = "unreadable";
      }
    hash.update(`${at}\0${info.size}\0${info.mtimeMs}\0${content}\n`);
  };
  /** What a macro or a build script there is given that lies elsewhere. */
  const beside = (path: string, text: string) => {
    if (!text.includes("../")) return;
    for (const written of namedTexts(text, path.endsWith("build.rs"))) {
      if (!written.includes("../") || /[\n*{?]/.test(written)) continue;
      const plain = written.replace(/^\//, "");
      for (const from of new Set([dirname(path), root])) {
        const named = resolve(from, plain);
        if (below(named, root) || below(root, named) || !existsSync(named))
          continue;
        if (![...listed].some((each) => below(named, each)))
          visit(named, `${relative(root, named)}`);
      }
    }
  };
  if (statSync(root, { throwIfNoEntry: false })) visit(realpathSync(root), "");
  if (count > MOST) hash.update(randomUUID());
  return hash.digest("hex");
}

/** The text of a Cargo configuration and of those it takes in. */
export function configTexts(path: string): string[] {
  const seen = new Set<string>();
  const out: string[] = [];
  const read = (at: string) => {
    if (seen.has(at)) return;
    seen.add(at);
    let text: string;
    try {
      text = readFileSync(at, "utf8");
    } catch {
      out.push("\0absent");
      return;
    }
    out.push(text);
    for (const each of includedConfigs(text)) read(resolve(dirname(at), each));
  };
  read(path);
  return out;
}
