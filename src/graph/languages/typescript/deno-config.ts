// SPDX-License-Identifier: MIT
import { posix } from "node:path";
import ts from "typescript";
import { isStackLimit } from "./nesting-limit.js";
import type { ContextFile } from "../../types.js";

/** Reading Deno config files: import maps, scopes, `exclude` lists and workspace members. */

export const relative = (path: string) => /^\.\.?(?:\/|$)/.test(path);
export const protocol = (path: string) => /^[a-z][a-z+.-]*:/i.test(path);
export const record = (value: unknown): Record<string, unknown> | undefined =>
  value !== null && typeof value === "object" && !Array.isArray(value)
    ? (value as Record<string, unknown>)
    : undefined;

export function read(file: ContextFile) {
  if (file.status !== "clean") return undefined;
  try {
    const parsed = ts.parseConfigFileTextToJson(file.path, file.text);
    return parsed.error ? undefined : record(parsed.config);
  } catch (error) {
    // Nested too deeply to read: unreadable, as a syntax error is.
    if (isStackLimit(error)) return undefined;
    throw error;
  }
}

/** Keep checkout paths distinct from external URLs and absolute host paths. */
export function checkoutPath(
  directory: string,
  path: string,
): string | undefined {
  if (/[\\%?#]/.test(path)) return undefined;
  const result = posix.join(directory, path);
  if (result === "." || result === "./") return "";
  return result !== ".." && !result.startsWith("../") ? result : undefined;
}

interface Mapping {
  prefix: boolean;
  key: string;
  target: string | undefined;
}

function mappings(input: unknown, base: string): Mapping[] | undefined {
  const object = input === undefined ? {} : record(input);
  if (!object) return undefined;
  const result: Mapping[] = [];
  for (const [key, raw] of Object.entries(object)) {
    if (!key) continue;
    const name = relative(key) ? checkoutPath(base, key) : key;
    if (name === undefined) continue;
    const prefix = key.endsWith("/");
    // Deno's inline maps expand a package root mapping to its subpaths too.
    const target =
      typeof raw === "string"
        ? relative(raw)
          ? checkoutPath(base, raw)
          : protocol(raw)
            ? raw
            : undefined
        : undefined;
    result.push({ key: name, prefix, target });
  }
  return result.sort((a, b) => b.key.length - a.key.length);
}

/**
 * The path segments an `exclude` entry may use: `**`, or names of ASCII
 * letters, digits and `._@+~-` with `*` and `?` wildcards. Deno 2.9.8 was
 * checked on every form this module reads: it rejects a
 * list with `**` inside a segment, rejects `https://`, and treats spaces,
 * colons, brackets, braces, escapes, empty segments and `.` or `..`
 * segments in ways this module does not model.
 */
const excludeSegment = /^(?:\*\*|[A-Za-z0-9._@+~*?-]+)$/;

/** One exclusion entry as path segments, or undefined outside the subset. */
function excludeSegments(entry: string): string[] | undefined {
  let path = entry.startsWith("./") ? entry.slice(2) : entry;
  if (path.endsWith("/")) path = path.slice(0, -1);
  if (!path) return undefined;
  const parts = path.split("/");
  return parts.every(
    (part) =>
      excludeSegment.test(part) &&
      part !== "." &&
      part !== ".." &&
      (part === "**" || !part.includes("**")),
  )
    ? parts
    : undefined;
}

/**
 * Whether a segment pattern matches one path segment. `*` and `?` match
 * code points within the segment. A wildcard at the start never matches a
 * leading `.`, as in Deno (`pkg/*.ts` leaves `pkg/.setup.ts`).
 */
function segmentMatches(pattern: string, name: string): boolean {
  if (/^[*?]/.test(pattern) && name.startsWith(".")) return false;
  const source = pattern
    .replace(/[.+^$()|\\[\]{}]/g, "\\$&")
    .replace(/\*/g, "[^/]*")
    .replace(/\?/g, "[^/]");
  return new RegExp(`^${source}$`, "u").test(name);
}

/**
 * Whether `parts` matches `path` or one of its ancestor directories. `**`
 * matches zero or more segments and does not enter a directory whose name
 * starts with `.`. A final bare `*` or `**` matches fewer dot names than
 * Deno's, which only keeps those files on Deno's route.
 */
function excludes(parts: readonly string[], path: readonly string[]) {
  const match = (i: number, j: number): boolean => {
    if (j === parts.length) return true;
    if (parts[j] === "**")
      return (
        match(i, j + 1) ||
        (i < path.length && !path[i]!.startsWith(".") && match(i + 1, j))
      );
    return (
      i < path.length &&
      segmentMatches(parts[j]!, path[i]!) &&
      match(i + 1, j + 1)
    );
  };
  return match(0, 0);
}

/**
 * A config's top-level `exclude` list as a path test relative to the config
 * directory. Undefined means there is no exclusion, and null means the
 * config cannot supply exclusion evidence. Deno applies `exclude` to
 * file discovery for its subcommands. It still resolves imports through
 * that config when it reaches an excluded file (C-69).
 *
 * Each entry is a checkout path with an optional leading `./` and one
 * optional trailing `/`, made of the segments `excludeSegment` allows. An
 * entry matches a file or any of its ancestor directories. A negated entry
 * can re-include files, and an entry outside the subset may make Deno
 * reject the list or read it differently. Either one means the whole list
 * excludes nothing here, whatever its other entries say.
 */
export function exclusions(
  data: Record<string, unknown>,
): ((path: string) => boolean) | undefined | null {
  if (data.include !== undefined) return null;
  const list = data.exclude;
  if (list === undefined) return undefined;
  if (!Array.isArray(list)) return null;
  const patterns: string[][] = [];
  for (const entry of list) {
    const parts =
      typeof entry === "string" && !entry.startsWith("!")
        ? excludeSegments(entry)
        : undefined;
    if (!parts) return null;
    patterns.push(parts);
  }
  return patterns.length
    ? (path) => {
        const segments = path.split("/");
        return patterns.some((parts) => excludes(parts, segments));
      }
    : undefined;
}

/** Literal directories and a final directory "*" are the supported members. */
export function workspaceMembership(
  data: Record<string, unknown>,
  hasManifest: (path: string) => boolean,
): ((path: string) => boolean) | null | undefined {
  const workspace = data.workspace;
  if (workspace === undefined) return undefined;
  const object = record(workspace);
  const members =
    object && Object.keys(object).length === 1 ? object.members : workspace;
  if (!Array.isArray(members)) return null;
  const exact = new Set<string>();
  const wildcards = new Set<string>();
  for (const member of members) {
    const parts =
      typeof member === "string" ? excludeSegments(member) : undefined;
    if (!parts || parts.includes("node_modules")) return null;
    const wildcard = parts.at(-1) === "*";
    const directories = wildcard ? parts.slice(0, -1) : parts;
    if (directories.some((part) => /[*?]/.test(part))) return null;
    const path = directories.join("/") || ".";
    const entries = wildcard ? wildcards : exact;
    if (entries.has(path) || (!wildcard && !hasManifest(path))) return null;
    entries.add(path);
  }
  if ([...exact].some((path) => wildcards.has(posix.dirname(path))))
    return null;
  return (path) =>
    exact.has(path) ||
    (!posix.basename(path).startsWith(".") &&
      wildcards.has(posix.dirname(path)));
}

export function mapFile(
  file: ContextFile,
  data: Record<string, unknown>,
  inline: boolean,
) {
  const base = posix.dirname(file.path);
  const entries = (input: unknown) => {
    const result = mappings(input, base);
    if (inline && result) {
      const keys = new Set(result.map(({ key }) => key));
      for (const { key, prefix, target } of [...result])
        if (
          !prefix &&
          target &&
          /^(?:npm|jsr):/.test(target) &&
          !keys.has(key + "/")
        )
          result.push({ key: key + "/", prefix: true, target: target + "/" });
      result.sort((a, b) => b.key.length - a.key.length);
    }
    return result;
  };
  const imports = entries(data.imports);
  const scopes = data.scopes === undefined ? {} : record(data.scopes);
  if (!imports || !scopes) return undefined;
  const scoped = [];
  /**
   * A scope whose reach this module does not model: Deno also applies `/`,
   * `file:///` and bare relative keys to checkout files. Remote scopes
   * cover only remote modules.
   */
  let opaqueScopes = false;
  for (const [scope, value] of Object.entries(scopes)) {
    const path = relative(scope) ? checkoutPath(base, scope) : undefined;
    if (path === undefined) {
      if (!/^https?:/i.test(scope)) opaqueScopes = true;
      continue;
    }
    const entriesForScope = entries(value);
    if (!entriesForScope) return undefined;
    scoped.push({
      path,
      prefix: scope.endsWith("/"),
      entries: entriesForScope,
    });
  }
  scoped.sort((a, b) => b.path.length - a.path.length);
  return { imports, scoped, opaqueScopes };
}

/** A checkout path relative to a config directory that contains it. */
export const relativeTo = (root: string, from: string) =>
  root === "." ? from : from.slice(root.length + 1);
