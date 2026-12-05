// SPDX-License-Identifier: MIT
/** C-109: Git link contents as Git hashes them, and the commits a checkout records. */
import { createHash } from "node:crypto";
import { lstat, readdir, readFile, readlink, realpath } from "node:fs/promises";
import { isAbsolute, join, posix } from "node:path";
import { safeGit } from "../../../shared/safe-git.js";
import { insideCheckout } from "../../../project/local-trust.js";

export type Unavailable = { unavailable: string };

export type Entry = {
  path: string;
  mode: "100644" | "100755" | "120000";
  sha1: string;
  sha256: string;
};

export const sha256 = (...parts: (string | Buffer)[]) => {
  const hash = createHash("sha256");
  for (const part of parts) hash.update(part).update("\u0000");
  return hash.digest("hex");
};
export const gitObject = (type: string, body: Buffer) =>
  createHash("sha1")
    .update(`${type} ${body.length}\u0000`)
    .update(body)
    .digest("hex");
export const byName = (a: { name: string }, b: { name: string }) =>
  Buffer.compare(Buffer.from(a.name), Buffer.from(b.name));

/** The commit the checkout records for a Git link, in HEAD and the index. */
export async function recordedCommit(
  root: string,
  path: string,
  signal?: AbortSignal,
): Promise<string | Unavailable> {
  const ask = (args: string[]) =>
    safeGit(args, {
      cwd: root,
      timeoutMs: 120_000,
      maxBytes: 1024 * 1024,
      ...(signal ? { signal } : {}),
    });
  const head = await ask(["ls-tree", "-z", "--full-tree", "HEAD", "--", path]);
  const index = await ask(["ls-files", "-s", "-z", "--", path]);
  if (
    !head ||
    !index ||
    head.kind !== "exited" ||
    head.code !== 0 ||
    index.kind !== "exited" ||
    index.code !== 0
  ) {
    signal?.throwIfAborted();
    return {
      unavailable: `the checkout's Git records for ${path} cannot be read`,
    };
  }
  const heads = head.stdout.split("\u0000").filter(Boolean);
  const staged = index.stdout.split("\u0000").filter(Boolean);
  const fromHead = /^160000 commit ([0-9a-f]{40})\t(.*)$/s.exec(heads[0] ?? "");
  const fromIndex = /^160000 ([0-9a-f]{40}) 0\t(.*)$/s.exec(staged[0] ?? "");
  if (
    heads.length !== 1 ||
    staged.length !== 1 ||
    !fromHead ||
    !fromIndex ||
    fromHead[2] !== path ||
    fromIndex[2] !== path
  )
    return {
      unavailable: `${path} is not a recorded Git link of the checkout`,
    };
  if (fromHead[1] !== fromIndex[1])
    return { unavailable: `${path} has a staged Git link change` };
  return fromHead[1]!;
}

/**
 * Every file of a Git link's contents as Git hashes it, read without
 * following links. Nested Git links must be empty folders.
 */
export async function listFiles(
  dir: string,
  nested: ReadonlySet<string>,
  signal?: AbortSignal,
): Promise<Entry[] | Unavailable> {
  const out: Entry[] = [];
  const walk = async (
    abs: string,
    rel: string,
  ): Promise<Unavailable | void> => {
    signal?.throwIfAborted();
    let names;
    try {
      names = (await readdir(abs, { withFileTypes: true })).sort(byName);
    } catch {
      return { unavailable: `${rel || "."} in a Git link input is unreadable` };
    }
    if (rel && !names.length)
      return { unavailable: `${rel} in a Git link input is an empty folder` };
    for (const entry of names) {
      const path = rel ? `${rel}/${entry.name}` : entry.name;
      const full = join(abs, entry.name);
      if (entry.name === ".git")
        return { unavailable: `a Git link input contains ${path}` };
      if (nested.has(path)) {
        const empty =
          entry.isDirectory() &&
          !(await readdir(full).catch(() => ["unreadable"])).length;
        if (!empty)
          return { unavailable: `nested Git link ${path} is not empty` };
        continue;
      }
      if (entry.isDirectory()) {
        const problem = await walk(full, path);
        if (problem) return problem;
        continue;
      }
      try {
        const info = await lstat(full);
        let body: Buffer;
        let mode: Entry["mode"];
        if (info.isSymbolicLink()) {
          const target = await readlink(full);
          // Only links that stay inside this Git link's folder.
          const resolved = posix.normalize(
            posix.join(posix.dirname(path), target),
          );
          if (
            isAbsolute(target) ||
            resolved === ".." ||
            resolved.startsWith("../")
          )
            return { unavailable: `${path} links out of its Git link` };
          // Resolve through intermediate symlinks before accepting the
          // target. Lexical normalization can erase a parent step that
          // the filesystem applies after following a link.
          const real = await realpath(full).catch(() => undefined);
          if (!real || !(await insideCheckout(real, dir)))
            return {
              unavailable: `${path} links out of its Git link or cannot be resolved`,
            };
          body = Buffer.from(target);
          mode = "120000";
        } else if (info.isFile()) {
          body = await readFile(full);
          mode = info.mode & 0o100 ? "100755" : "100644";
        } else return { unavailable: `${path} is not a file or folder` };
        out.push({
          path,
          mode,
          sha1: gitObject("blob", body),
          sha256: createHash("sha256").update(body).digest("hex"),
        });
      } catch {
        return { unavailable: `${path} in a Git link input is unreadable` };
      }
    }
  };
  const problem = await walk(dir, "");
  for (const path of nested)
    if (!(await lstat(join(dir, path)).catch(() => undefined))?.isDirectory())
      return { unavailable: `nested Git link ${path} is missing` };
  return problem ?? out;
}

/** Git's tree hash for a set of blobs and nested Git links. */
export function treeHash(
  entries: readonly Entry[],
  nested: readonly { path: string; commit: string }[],
): string {
  type Node = {
    files: Map<string, { mode: string; sha1: string }>;
    dirs: Map<string, Node>;
  };
  const make = (): Node => ({ files: new Map(), dirs: new Map() });
  const top = make();
  const place = (path: string, mode: string, sha1: string) => {
    const parts = path.split("/");
    let node = top;
    for (const part of parts.slice(0, -1)) {
      if (!node.dirs.has(part)) node.dirs.set(part, make());
      node = node.dirs.get(part)!;
    }
    node.files.set(parts.at(-1)!, { mode, sha1 });
  };
  for (const entry of entries) place(entry.path, entry.mode, entry.sha1);
  for (const link of nested) place(link.path, "160000", link.commit);
  const hash = (node: Node): string => {
    const items: { sort: string; name: string; mode: string; sha1: string }[] =
      [];
    for (const [name, file] of node.files)
      items.push({ sort: name, name, ...file });
    for (const [name, dir] of node.dirs)
      items.push({ sort: `${name}/`, name, mode: "40000", sha1: hash(dir) });
    items.sort((a, b) =>
      Buffer.compare(Buffer.from(a.sort), Buffer.from(b.sort)),
    );
    return gitObject(
      "tree",
      Buffer.concat(
        items.flatMap((item) => [
          Buffer.from(`${item.mode} ${item.name}\u0000`),
          Buffer.from(item.sha1, "hex"),
        ]),
      ),
    );
  };
  return hash(top);
}

export const digestOf = (entries: readonly Entry[]) =>
  sha256(...entries.map((e) => `${e.path}\u0000${e.mode}\u0000${e.sha256}`));
