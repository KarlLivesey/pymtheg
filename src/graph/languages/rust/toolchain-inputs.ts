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
import {
  chmod,
  copyFile,
  lstat,
  mkdir,
  readdir,
  readFile,
  readlink,
  realpath,
  symlink,
} from "node:fs/promises";
import { join } from "node:path";
import { hashParts } from "../../../shared/identity.js";
import type { RustInputs } from "../../../shared/config.js";
import { insideFolder } from "../../../project/repository-programs.js";
import {
  digestOf,
  gitObject,
  listFiles,
  recordedCommit,
  treeHash,
  type Unavailable,
} from "./toolchain-inputs-git.js";
import {
  effectivePkgConfig,
  nativeDigest,
  overlaps,
} from "./toolchain-inputs-native.js";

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

const cleanPath = (path: string) =>
  path.length > 0 &&
  !path.includes("\\") &&
  !path.includes("\0") &&
  path
    .split("/")
    .every((part) => part && part !== "." && part !== ".." && part !== ".git");
const contains = (outer: string, inner: string) =>
  inner === outer || inner.startsWith(`${outer}/`);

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
      (await insideFolder(commitObject, root))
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
    fingerprint: hashParts(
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
