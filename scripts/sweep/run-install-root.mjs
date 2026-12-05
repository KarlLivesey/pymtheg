// SPDX-License-Identifier: MIT
// Where each repository's dependencies are installed, and whether that
// install may be used.

import { lstat, readFile, realpath, stat } from "node:fs/promises";
import { join } from "node:path";
import { exists } from "./run-env.mjs";

// C-74: an independent package root. A pin's checkout can hold a package
// root with its own tracked npm manifest and lockfile that the root install
// does not reach. One such root per exact pin, listed in
// sweep/install-roots.json, is prepared with the same script-free, frozen
// installer and completeness rule as the checkout root. Only independent
// npm roots are supported.
const npmLockfiles = ["npm-shrinkwrap.json", "package-lock.json"];
const otherLockfiles = ["pnpm-lock.yaml", "yarn.lock", "bun.lock", "bun.lockb"];
const installRootPath = /^[\w.@+-]+(?:\/[\w.@+-]+)*$/;
const installRootForbidden = new Set([".", "..", ".git", ".pymtheg", "node_modules"]);

/** The configured independent root of each exact pin, checked. */
export function checkedInstallRoots(config) {
  if (config?.schema !== 1 || !Array.isArray(config.pins)) throw Error("Expected install roots schema 1 with a pins list");
  const selected = new Map();
  for (const pin of config.pins) {
    if (!/^[\w.-]+\/[\w.-]+$/.test(pin?.id) || !/^[0-9a-f]{40}$/.test(pin.commit) || "roots" in pin) {
      throw Error("Each install root pin needs a repository ID, a full commit SHA and one root");
    }
    const path = pin.root;
    if (typeof path !== "string" || !installRootPath.test(path) ||
        path.split("/").some((part) => installRootForbidden.has(part))) {
      throw Error(`Install root must be a relative path inside the checkout: ${JSON.stringify(path)}`);
    }
    const key = `${pin.id.toLowerCase()}@${pin.commit}`;
    if (selected.has(key)) throw Error(`Duplicate install root pin: ${pin.id}`);
    selected.set(key, path);
  }
  return selected;
}

/** The root configured for this exact pin (id and commit), or undefined. */
export function installRootFor(selected, repo) {
  return selected.get(`${repo.id.toLowerCase()}@${repo.commit}`);
}

/**
 * The root a run prepares for a pin: from the verified selection alone, and
 * only in installed mode. Anything a manifest row carries is ignored.
 */
export function effectiveInstallRoot(selected, repo, installed) {
  return installed && selected ? installRootFor(selected, repo) : undefined;
}

/**
 * A stored record is reusable only under the install-root policy it was
 * measured with: adding, removing or changing a pin's root reruns it.
 */
export function receiptMatchesInstallRoot(record, path) {
  return (record.installRoot ?? null) === (path ?? null);
}

/**
 * Why a configured root cannot be prepared, decided from the tracked listing
 * (`git ls-tree -rz`) and the fresh checkout before any installer runs, or
 * undefined when it can. No workspace scope may reach the root: neither the
 * checkout root, nor any directory above the root, nor the root itself may
 * declare workspaces. The manifest and an npm lockfile must be tracked
 * regular files in the root's own directory, with no other package manager's
 * lockfile, no non-npm `packageManager` and no project `.npmrc`, and every
 * path part must be a real directory inside the checkout.
 */
export async function installRootProblem(checkout, listing, path) {
  const tracked = new Map();
  for (const item of listing.split("\0")) {
    const tab = item.indexOf("\t");
    if (tab >= 0) tracked.set(item.slice(tab + 1), item.slice(0, tab).split(" ")[0]);
  }
  const parts = path.split("/");
  for (let depth = 0; depth <= parts.length; depth++) {
    const prefix = parts.slice(0, depth).map((part) => `${part}/`).join("");
    const mode = tracked.get(`${prefix}package.json`);
    let manifest;
    if (mode === "100644") {
      try {
        manifest = JSON.parse(await readFile(join(checkout, `${prefix}package.json`), "utf8"));
      } catch {
        manifest = null;
      }
      if (typeof manifest !== "object") manifest = null;
      if (manifest === null) return "unreadable-manifest";
    } else if (mode) return "irregular-manifest";
    if (manifest?.workspaces !== undefined || tracked.has(`${prefix}pnpm-workspace.yaml`))
      return depth === parts.length ? "root-declares-workspaces" : "ancestor-workspaces";
    if (depth === parts.length) {
      if (!manifest) return "untracked-manifest";
      if (manifest.packageManager !== undefined && !/^npm@/.test(manifest.packageManager)) return "not-npm";
    }
  }
  let directory = checkout;
  for (const part of parts) {
    directory = join(directory, part);
    const stat = await lstat(directory).catch(() => undefined);
    if (!stat?.isDirectory()) return "not-a-directory";
  }
  const real = await realpath(directory);
  if (!real.startsWith(`${await realpath(checkout)}/`)) return "outside-checkout";
  if (tracked.has(`${path}/.npmrc`) || await exists(join(directory, ".npmrc"))) return "project-npm-config";
  for (const name of otherLockfiles)
    if (tracked.has(`${path}/${name}`) || await exists(join(directory, name))) return "not-npm";
  let locked = false;
  for (const name of npmLockfiles) {
    const mode = tracked.get(`${path}/${name}`);
    if (mode === "100644") locked = true;
    else if (mode || await exists(join(directory, name))) return "untracked-lockfile";
  }
  return locked ? undefined : "missing-lockfile";
}
