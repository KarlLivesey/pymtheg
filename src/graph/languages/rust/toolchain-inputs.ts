// SPDX-License-Identifier: MIT
/**
 * C-109: prepared compiler inputs for the Rust route's compiler copy only.
 *
 * This machine's owner declares, beside a trusted checkout's trust answer
 * (LocalTrust.rustInputs, never a repository), exported contents for the
 * checkout's recorded Git links and the native files the build reads
 * outside Cargo. Nothing is fetched. Before the route computes its key:
 *
 * - Parent fact: the checkout's HEAD tree and its index both record each
 *   declared path as one Git link (mode 160000, stage 0) with the same
 *   commit, and the checkout's folder there is a plain, empty folder or
 *   absent.
 * - Child commit: the declared commit object's Git hash is that commit and
 *   names a tree.
 * - Child bytes: the declared files, read without following links, hash to
 *   that tree with Git's blob and tree rules. Nested Git links are empty
 *   folders recorded by commit; a symbolic link stays inside its Git link;
 *   an unreadable, special, extra or `.git` entry, or an empty folder, fails.
 * - Placement: clean relative paths, none inside another; the declared
 *   folders and the checkout do not overlap either way.
 * - Native boundary: every declared native file, by path, mode and content,
 *   and the pkg-config the run's PATH finds (which must be the declared one
 *   when one is declared), by path and content.
 *
 * The fingerprint over all of these joins the route's key, so a change to
 * any declared byte, commit or native file runs the route again. After the
 * snapshot's files are written into the run's copy, the verified files are
 * written at each Git link path there, and only there, and verified again;
 * the native boundary is checked again after the run. The graph's checkout,
 * inventory and capture never change. Any failure makes the route
 * unavailable with its reason, so the source-only rows stand.
 */
import { createHash } from "node:crypto";
import { constants } from "node:fs";
import {
  access,
  chmod,
  copyFile,
  lstat,
  mkdir,
  readdir,
  readFile,
  readlink,
  realpath,
  stat,
  symlink,
} from "node:fs/promises";
import { delimiter, isAbsolute, join, posix } from "node:path";
import type { RustInputs } from "../../../shared/config.js";
import { safeGit } from "../../../shared/safe-git.js";
import { insideCheckout } from "../../../project/local-trust.js";

type Unavailable = { unavailable: string };

/** One verified Git link, as the route reports it and copies it. */
export interface VerifiedGitlink {
  path: string;
  commit: string;
  tree: string;
  /** SHA-256 over every entry's path, mode and content. */
  digest: string;
  files: string;
  nested: { path: string; commit: string }[];
}

export interface VerifiedInputs {
  gitlinks: VerifiedGitlink[];
  /** SHA-256 over the declared native files (absent when none). */
  native?: string;
  /** The pkg-config the run's PATH finds, by content (or `absent`). */
  pkgConfig: string;
  /** Joins the route's key. */
  fingerprint: string;
  /** For the second native check after the run. */
  declared: RustInputs;
  path: string;
}

type Entry = {
  path: string;
  mode: "100644" | "100755" | "120000";
  sha1: string;
  sha256: string;
};

const sha256 = (...parts: (string | Buffer)[]) => {
  const hash = createHash("sha256");
  for (const part of parts) hash.update(part).update("\u0000");
  return hash.digest("hex");
};
const gitObject = (type: string, body: Buffer) =>
  createHash("sha1")
    .update(`${type} ${body.length}\u0000`)
    .update(body)
    .digest("hex");
const cleanPath = (path: string) =>
  path.length > 0 &&
  !path.includes("\\") &&
  !path.includes("\0") &&
  path
    .split("/")
    .every((part) => part && part !== "." && part !== ".." && part !== ".git");
const contains = (outer: string, inner: string) =>
  inner === outer || inner.startsWith(`${outer}/`);
const byName = (a: { name: string }, b: { name: string }) =>
  Buffer.compare(Buffer.from(a.name), Buffer.from(b.name));

/** Whether two real folders overlap either way, by file identity. */
const overlaps = async (a: string, b: string) =>
  (await insideCheckout(a, b)) || (await insideCheckout(b, a));

/** The commit the checkout records for a Git link, in HEAD and the index. */
async function recordedCommit(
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
async function listFiles(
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
function treeHash(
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

const digestOf = (entries: readonly Entry[]) =>
  sha256(...entries.map((e) => `${e.path}\u0000${e.mode}\u0000${e.sha256}`));

/**
 * The declared native files as they are now: each path's real location,
 * and every file under it by path, mode and content (links by target,
 * never followed). A special or unreadable file fails.
 */
async function nativeDigest(
  root: string,
  paths: readonly string[],
  signal?: AbortSignal,
): Promise<string | Unavailable> {
  const parts: string[] = [];
  const walk = async (abs: string): Promise<Unavailable | void> => {
    signal?.throwIfAborted();
    let info;
    try {
      info = await lstat(abs);
    } catch {
      return { unavailable: `declared native input ${abs} cannot be read` };
    }
    if (info.isSymbolicLink()) {
      parts.push(`${abs}\u0000link\u0000${await readlink(abs)}`);
      return;
    }
    if (info.isFile()) {
      try {
        parts.push(
          `${abs}\u0000${info.mode & 0o777}\u0000${createHash("sha256")
            .update(await readFile(abs))
            .digest("hex")}`,
        );
      } catch {
        return { unavailable: `declared native input ${abs} cannot be read` };
      }
      return;
    }
    if (!info.isDirectory())
      return {
        unavailable: `declared native input ${abs} is not a file or folder`,
      };
    let names;
    try {
      names = (await readdir(abs, { withFileTypes: true })).sort(byName);
    } catch {
      return { unavailable: `declared native input ${abs} cannot be read` };
    }
    parts.push(`${abs}\u0000folder`);
    for (const entry of names) {
      const problem = await walk(join(abs, entry.name));
      if (problem) return problem;
    }
  };
  for (const path of [...paths].sort()) {
    let real: string;
    try {
      real = await realpath(path);
    } catch {
      return { unavailable: `declared native input ${path} cannot be read` };
    }
    if (await overlaps(real, root))
      return {
        unavailable: `declared native input ${path} overlaps the checkout`,
      };
    parts.push(`${path}\u0000${real}`);
    const problem = await walk(real);
    if (problem) return problem;
  }
  return sha256("c109-native", ...parts);
}

/**
 * The pkg-config the run's PATH finds (the first, as a build script's
 * pkg-config crate would run it), by path and content; `absent` when none.
 * A declared one must be that one.
 */
async function effectivePkgConfig(
  root: string,
  path: string,
  declared: string | undefined,
): Promise<string | Unavailable> {
  let found: string | undefined;
  for (const dir of path.split(delimiter)) {
    if (!dir || !isAbsolute(dir)) continue;
    const candidate = join(dir, "pkg-config");
    try {
      if (!(await stat(candidate)).isFile()) continue;
      await access(candidate, constants.X_OK);
      found = candidate;
      break;
    } catch {
      /* next */
    }
  }
  if (declared !== undefined) {
    const real = await realpath(declared).catch(() => undefined);
    if (!found || !real || (await realpath(found)) !== real)
      return {
        unavailable: `the pkg-config on the Rust route's PATH is not the declared ${declared}`,
      };
  }
  if (!found) return "absent";
  const real = await realpath(found);
  if (await insideCheckout(real, root))
    return {
      unavailable:
        "the pkg-config on the Rust route's PATH lies inside the checkout",
    };
  try {
    return sha256(
      "c109-pkg-config",
      found,
      real,
      createHash("sha256")
        .update(await readFile(real))
        .digest("hex"),
    );
  } catch {
    return { unavailable: `the pkg-config at ${found} cannot be read` };
  }
}

/**
 * The declared inputs, verified against the checkout, or why they cannot
 * be used. `path` is the PATH every route process runs with.
 */
export async function verifyRustInputs(
  root: string,
  declared: RustInputs,
  path: string,
  signal?: AbortSignal,
): Promise<VerifiedInputs | Unavailable> {
  const seen = new Set<string>();
  for (const input of declared.gitlinks) {
    if (!cleanPath(input.path))
      return {
        unavailable: `the declared Git link path ${JSON.stringify(input.path)} is not a clean relative path`,
      };
    if (seen.has(input.path))
      return { unavailable: `${input.path} is declared twice` };
    seen.add(input.path);
    for (const nested of input.nested ?? [])
      if (!cleanPath(nested.path))
        return {
          unavailable: `${input.path} declares an invalid nested Git link`,
        };
  }
  for (const a of seen)
    for (const b of seen)
      if (a !== b && contains(a, b))
        return { unavailable: `${b} is inside the declared Git link ${a}` };
  const gitlinks: VerifiedGitlink[] = [];
  for (const input of [...declared.gitlinks].sort((a, b) =>
    a.path < b.path ? -1 : a.path > b.path ? 1 : 0,
  )) {
    signal?.throwIfAborted();
    const { path } = input;
    const nested = [...(input.nested ?? [])].sort((a, b) =>
      a.path < b.path ? -1 : 1,
    );
    let files: string, commitObject: string;
    try {
      files = await realpath(input.files);
      commitObject = await realpath(input.commitObject);
    } catch {
      return { unavailable: `${path} contents cannot be read` };
    }
    if (
      (await overlaps(files, root)) ||
      (await insideCheckout(commitObject, root))
    )
      return { unavailable: `${path} contents overlap the checkout` };
    const commit = await recordedCommit(root, path, signal);
    if (typeof commit !== "string") return commit;
    // The checkout's own folder there: a plain, empty folder, or absent.
    let at = root;
    for (const part of path.split("/")) {
      at = join(at, part);
      const info = await lstat(at).catch(() => undefined);
      if (!info) break;
      if (!info.isDirectory() || info.isSymbolicLink())
        return { unavailable: `${path} in the checkout is not a plain folder` };
    }
    const here = await readdir(join(root, path)).catch(
      (error: NodeJS.ErrnoException) =>
        error.code === "ENOENT" || error.code === "ENOTDIR"
          ? []
          : ["unreadable"],
    );
    if (here.length)
      return { unavailable: `${path} is already populated in the checkout` };
    let object: Buffer;
    try {
      if (!(await lstat(commitObject)).isFile()) throw Error("not a file");
      object = await readFile(commitObject);
    } catch {
      return { unavailable: `${path} commit object cannot be read` };
    }
    if (gitObject("commit", object) !== commit)
      return {
        unavailable: `${path} commit object is not the recorded commit ${commit}`,
      };
    const tree = /^tree ([0-9a-f]{40})\n/.exec(object.toString("latin1"))?.[1];
    if (!tree) return { unavailable: `${path} commit object names no tree` };
    const entries = await listFiles(
      files,
      new Set(nested.map((n) => n.path)),
      signal,
    );
    if ("unavailable" in entries) return entries;
    if (treeHash(entries, nested) !== tree)
      return { unavailable: `${path} contents do not match commit ${commit}` };
    gitlinks.push({
      path,
      commit,
      tree,
      digest: digestOf(entries),
      files,
      nested,
    });
  }
  const native = declared.native
    ? await nativeDigest(root, declared.native.paths, signal)
    : undefined;
  if (typeof native === "object") return native;
  const pkgConfig = await effectivePkgConfig(
    root,
    path,
    declared.native?.pkgConfig,
  );
  if (typeof pkgConfig === "object") return pkgConfig;
  return {
    gitlinks,
    ...(native === undefined ? {} : { native }),
    pkgConfig,
    fingerprint: sha256(
      "c109-inputs",
      ...gitlinks.map(
        (g) =>
          `${g.path}\u0000${g.commit}\u0000${g.tree}\u0000${g.digest}\u0000${g.nested.map((n) => `${n.path}@${n.commit}`).join(",")}`,
      ),
      native ?? "no native inputs",
      pkgConfig,
    ),
    declared,
    path,
  };
}

/** Whether the native boundary is as it was verified (after a run). */
export async function nativeUnchanged(
  root: string,
  inputs: VerifiedInputs,
  signal?: AbortSignal,
): Promise<boolean> {
  const native = inputs.declared.native
    ? await nativeDigest(root, inputs.declared.native.paths, signal)
    : undefined;
  const pkgConfig = await effectivePkgConfig(
    root,
    inputs.path,
    inputs.declared.native?.pkgConfig,
  );
  return native === inputs.native && pkgConfig === inputs.pkgConfig;
}

/**
 * Writes the verified contents into the run's copy of the project, at each
 * Git link path only, and verifies the copy again, so a change made after
 * the key was taken cannot reach the compiler.
 */
export async function applyRustInputs(
  project: string,
  inputs: VerifiedInputs,
  signal?: AbortSignal,
): Promise<Unavailable | undefined> {
  for (const input of inputs.gitlinks) {
    let at = project;
    for (const part of input.path.split("/")) {
      at = join(at, part);
      const info = await lstat(at).catch(() => undefined);
      if (!info) await mkdir(at, { mode: 0o700 });
      else if (!info.isDirectory() || info.isSymbolicLink())
        return {
          unavailable: `${input.path} in the run's copy is not a plain folder`,
        };
    }
    if ((await readdir(at)).length)
      return { unavailable: `${input.path} in the run's copy is not empty` };
    const nested = new Set(input.nested.map((n) => n.path));
    const entries = await listFiles(input.files, nested, signal);
    if ("unavailable" in entries) return entries;
    for (const link of input.nested)
      await mkdir(join(at, link.path), { recursive: true, mode: 0o700 });
    for (const entry of entries) {
      signal?.throwIfAborted();
      const from = join(input.files, entry.path);
      const to = join(at, entry.path);
      await mkdir(join(to, ".."), { recursive: true, mode: 0o700 });
      if (entry.mode === "120000") await symlink(await readlink(from), to);
      else {
        await copyFile(from, to);
        await chmod(to, entry.mode === "100755" ? 0o700 : 0o600);
      }
    }
    const copied = await listFiles(at, nested, signal);
    if (
      "unavailable" in copied ||
      digestOf(copied) !== input.digest ||
      treeHash(copied, input.nested) !== input.tree
    )
      return { unavailable: `${input.path} changed while it was copied` };
  }
  return undefined;
}

/** The report of verified inputs: commits, trees and digests, no machine paths. */
export function inputsReport(inputs: VerifiedInputs) {
  return {
    fingerprint: inputs.fingerprint,
    gitlinks: inputs.gitlinks.map(({ path, commit, tree, digest, nested }) => ({
      path,
      commit,
      tree,
      digest,
      ...(nested.length ? { nested: nested.length } : {}),
    })),
    ...(inputs.native ? { native: inputs.native } : {}),
    pkgConfig: inputs.pkgConfig,
  };
}
