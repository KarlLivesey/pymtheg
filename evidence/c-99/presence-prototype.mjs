// SPDX-License-Identifier: MIT
// C-99 diagnosis prototype (not product code): a three-valued proof of which
// installed package directory Deno's manual `node_modules` lookup selects.
//
//   present     every probed path component was read inside the checkout,
//               and the nearest candidate is a directory with a package.json;
//   absent      every nearer candidate is proved missing (ENOENT, including a
//               dangling link), and no candidate exists up to the checkout root;
//   unverified  a candidate leaves the checkout, cannot be read, loops, is not
//               a directory, has no manifest, or the walk reaches the root
//               without a provider (Deno would continue above the checkout).
//
// Link targets are followed physically, one component at a time, so a `..`
// after a symlinked component goes to the symlink's physical parent.
// `trace` lists every path probed with what was seen: the input a persisted
// answer must re-check (absence included) before it is reused.
import { lstatSync, readlinkSync } from "node:fs";
import { join, posix } from "node:path";

const MAX_HOPS = 40;

/** Physically resolves a checkout-relative path. */
export function resolvePhysical(root, path, trace) {
  let hops = 0;
  // `segments` is the physical location reached so far, relative to root.
  const walk = (segments, components) => {
    for (let i = 0; i < components.length; i++) {
      const part = components[i];
      if (part === "" || part === ".") continue;
      if (part === "..") {
        if (!segments.length) return { state: "unverified", reason: "escapes-checkout" };
        segments = segments.slice(0, -1);
        continue;
      }
      const at = [...segments, part];
      const relative = at.join("/");
      let stat;
      try {
        stat = lstatSync(join(root, relative));
      } catch (error) {
        trace.push({ path: relative, kind: error.code === "ENOENT" ? "absent" : `error:${error.code}` });
        if (error.code === "ENOENT") return { state: "absent", at: relative };
        return { state: "unverified", reason: error.code, at: relative };
      }
      if (stat.isSymbolicLink()) {
        const text = readlinkSync(join(root, relative));
        trace.push({ path: relative, kind: "link", target: text, ino: stat.ino, mtimeNs: String(stat.mtimeMs) });
        if (++hops > MAX_HOPS) return { state: "unverified", reason: "link-loop", at: relative };
        if (posix.isAbsolute(text)) {
          const inside = text === root ? "" : text.startsWith(root + "/") ? text.slice(root.length + 1) : undefined;
          if (inside === undefined) return { state: "unverified", reason: "escapes-checkout", at: relative };
          const result = walk([], inside.split("/"));
          if (result.state !== "present") return result;
          segments = result.segments;
        } else {
          const result = walk(segments, text.split("/"));
          if (result.state !== "present") return result;
          segments = result.segments;
        }
      } else {
        trace.push({ path: relative, kind: stat.isDirectory() ? "dir" : "file", ino: stat.ino, mtimeNs: String(stat.mtimeMs) });
        if (!stat.isDirectory() && i < components.length - 1)
          return { state: "unverified", reason: "not-a-directory", at: relative };
        segments = at;
      }
    }
    return { state: "present", segments };
  };
  const result = walk([], path.split("/"));
  return result.state === "present" ? { state: "present", path: result.segments.join("/") } : result;
}

/** The package directory Deno's manual lookup selects for `name` from `fromDirectory`. */
export function selectProvider(root, fromDirectory, name) {
  const trace = [];
  for (let directory = fromDirectory; ; directory = posix.dirname(directory)) {
    const candidate = (directory === "." ? "" : directory + "/") + "node_modules/" + name;
    const found = resolvePhysical(root, candidate, trace);
    if (found.state === "present") {
      const target = resolvePhysical(root, found.path, trace);
      let manifest;
      try {
        manifest = lstatSync(join(root, found.path, "package.json"));
        trace.push({ path: found.path + "/package.json", kind: "file", ino: manifest.ino, mtimeNs: String(manifest.mtimeMs) });
      } catch {
        trace.push({ path: found.path + "/package.json", kind: "absent" });
      }
      const isDirectory = (() => { try { return lstatSync(join(root, target.path)).isDirectory(); } catch { return false; } })();
      if (!isDirectory) return { state: "unverified", reason: "not-a-directory", candidate, trace };
      if (!manifest?.isFile()) return { state: "unverified", reason: "no-manifest", candidate, trace };
      return { state: "present", candidate, provider: found.path, trace };
    }
    if (found.state === "unverified") return { ...found, candidate, trace };
    if (directory === ".") return { state: "unverified", reason: "no-provider-in-checkout", trace };
  }
}
