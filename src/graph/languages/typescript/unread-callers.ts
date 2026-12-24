// SPDX-License-Identifier: MIT
// Which files that are not read can call a function: those whose text imports
// something (unread-imports.ts) that can lead to it. A path is followed to a
// checkout file; what a published package shows is known apart
// (package-shown.ts); a declared dependency leads outside.
import { builtinModules } from "node:module";
import { posix } from "node:path";
import type { ContextFile } from "../../types.js";
import type { Place } from "./handed-facts.js";
import { readImports } from "./unread-imports.js";

/** A module's path without what an import may leave out or write otherwise. */
const stemOf = (path: string) =>
  path
    .replace(/[?#].*$/, "")
    .replace(/(?:\.d)?\.[cm]?[jt]sx?$/, "")
    .replace(/(?:^|\/)index$/, "");
const lastOf = (path: string) => path.split("/").at(-1)!;
const packageOf = (name: string) =>
  name
    .split("/")
    .slice(0, name.startsWith("@") ? 2 : 1)
    .join("/");

/** Where an import leads: to some of these files, or to a place that is not
 * known, which may give out anything of the checkout. */
type Lead = ReadonlySet<string> | "unknown";
interface Reader {
  path: string;
  /** Undefined: its text could not be read, so it may import anything. */
  imports: { lead: Lead; names: ReadonlySet<string> | null }[] | undefined;
  members: ReadonlySet<string>;
}

/** Finds a file that can call a function without being read, and says why. */
export function unreadCallers(
  /** The files that are not read, with what they import. */
  unread: readonly ContextFile[],
  /** Every source file of the checkout. */
  sources: readonly string[],
  manifests: readonly ContextFile[],
): (
  place: Place,
  name: string,
  aliases: readonly string[],
) => readonly [file: string, why: string] | undefined {
  if (!unread.length) return () => undefined;
  const byStem = new Map<string, string[]>();
  const byLast = new Map<string, string[]>();
  for (const path of sources) {
    const stem = stemOf(path);
    for (const [index, key] of [
      [byStem, stem],
      [byLast, lastOf(stem)],
    ] as const) {
      const files = index.get(key);
      if (files) files.push(path);
      else index.set(key, [path]);
    }
  }
  const packages = packagesOf(manifests);

  /** Undefined: outside the checkout, or what is shown and known apart. */
  function leadOf(from: string, written: string): Lead | undefined {
    if (written.includes("${")) return "unknown";
    if (/^\.{1,2}(?:\/|$)/.test(written)) {
      const at = stemOf(posix.join(posix.dirname(from), written));
      const files = byStem.get(at);
      // Nothing there: what a build puts there can be made of anything.
      return files ? new Set(files) : "unknown";
    }
    if (/^[a-z][a-z\d+.-]*:/i.test(written) && !written.startsWith("node:"))
      return undefined;
    if (written.startsWith("/")) {
      // From the root of a site, which can be any folder.
      const stem = stemOf(written);
      const files = (byLast.get(lastOf(stem)) ?? []).filter((path) =>
        `/${stemOf(path)}`.endsWith(stem),
      );
      return files.length ? new Set(files) : "unknown";
    }
    const name = packageOf(written.replace(/^node:/, ""));
    const own = packages.own.get(name);
    if (own !== undefined) return own ? undefined : "unknown";
    if (packages.outside.has(name)) return undefined;
    // An alias somebody else resolves (`@/run`): by its last part.
    const files = byLast.get(lastOf(stemOf(written)));
    return files ? new Set(files) : "unknown";
  }

  const readers = unread.map(({ path, text, status }): Reader => {
    if (status === "failed")
      return { path, imports: undefined, members: new Set() };
    const { imports, members } = readImports(text);
    return {
      path,
      members: new Set(members),
      imports: imports.flatMap(([written, names]) => {
        const lead = leadOf(path, written);
        return lead ? [{ lead, names: names && new Set(names) }] : [];
      }),
    };
  });
  return ([file], name, aliases) => {
    const called = [name, ...aliases];
    for (const { path, imports, members } of readers) {
      if (!imports) return [path, "a file that is not read"];
      for (const { lead, names } of imports) {
        const there = lead !== "unknown" && lead.has(file);
        if (
          names
            ? called.some((one) => names.has(one))
            : // The module itself as a whole; another may give the function out,
              // under its name or, as its default, under any.
              there ||
              called.some((one) => one === "default" || members.has(one))
        )
          return [path, "a file that is not read can import it"];
      }
    }
    return undefined;
  };
}

/** The checkout's packages, and whether what each shows is known to all
 * (published, with entries); and the packages it takes from outside. */
function packagesOf(manifests: readonly ContextFile[]) {
  const own = new Map<string, boolean>();
  const outside = new Set<string>(builtinModules);
  for (const { path, text } of manifests) {
    if (posix.basename(path) !== "package.json") continue;
    let json: Record<string, unknown>;
    try {
      json = (JSON.parse(text) ?? {}) as Record<string, unknown>;
    } catch {
      continue;
    }
    if (typeof json.name === "string")
      own.set(
        json.name,
        json.private !== true && !!(json.exports ?? json.main ?? json.module),
      );
    for (const field of [
      "dependencies",
      "devDependencies",
      "peerDependencies",
      "optionalDependencies",
    ])
      for (const name of Object.keys((json[field] ?? {}) as object))
        outside.add(name);
  }
  return { own, outside };
}
