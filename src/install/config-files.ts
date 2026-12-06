// SPDX-License-Identifier: MIT
// Adding and removing one named MCP server entry in an agent's configuration
// file, leaving everything else as it was: other servers and settings are
// kept, JSON keeps its indentation and key order, and Codex's TOML is edited
// as text, so only Pymtheg's own keys change. Each change is planned first
// (read and checked, writing nothing) so a command refuses before writing
// any file when one of its files cannot be edited. A file is backed up before
// its first change. Writing the same entry again changes nothing.
import {
  constants,
  copyFileSync,
  existsSync,
  lstatSync,
  mkdirSync,
  readFileSync,
  realpathSync,
} from "node:fs";
import { dirname, isAbsolute, join, relative, sep } from "node:path";
import { atomicWrite } from "../reporting/publish.js";
import type { Launch } from "./targets.js";

export type Change = "created" | "updated" | "unchanged" | "removed" | "absent";

/** A file this cannot edit safely (comments, not an object), with why. */
export class ConfigError extends Error {}

const SERVER = "pymtheg";

type Json = Record<string, unknown>;
const isObject = (v: unknown): v is Json =>
  !!v && typeof v === "object" && !Array.isArray(v);

function readJson(path: string): { text: string; value: Json } | null {
  if (!existsSync(path)) return null;
  const text = readFileSync(path, "utf8");
  if (!text.trim()) return { text, value: {} };
  let value: unknown;
  try {
    value = JSON.parse(text);
  } catch {
    throw new ConfigError(
      `${path} is not plain JSON (it may hold comments), so it was left as it is`,
    );
  }
  if (!isObject(value))
    throw new ConfigError(`${path} does not hold a JSON object`);
  return { text, value };
}

/** The file's own indentation, else two spaces. */
const indentOf = (text: string) => /^([ \t]+)"/m.exec(text)?.[1] ?? "  ";

const present = (path: string) => {
  try {
    lstatSync(path);
    return true;
  } catch {
    return false;
  }
};

/**
 * The file to edit. A project's own file (`project` given) must lie inside
 * the project with no symbolic link on the way, so a repository cannot send
 * a local install elsewhere. A user's own file may be a link (dotfiles kept
 * elsewhere): its target is edited and the link stays.
 */
export function editablePath(file: string, project?: string): string {
  if (project === undefined) {
    if (!present(file) || !lstatSync(file).isSymbolicLink()) return file;
    try {
      return realpathSync(file);
    } catch {
      throw new ConfigError(`${file} is a link to a missing file`);
    }
  }
  const root = realpathSync(project);
  const inside = relative(project, file);
  if (!inside || inside.startsWith("..") || isAbsolute(inside))
    throw new ConfigError(`${file} is outside the project`);
  let here = root;
  for (const part of inside.split(sep)) {
    here = join(here, part);
    if (!present(here)) break;
    if (lstatSync(here).isSymbolicLink())
      throw new ConfigError(
        `${here} is a symbolic link; a project's files are edited only inside the project, so it was left as it is`,
      );
  }
  return join(root, inside);
}

/**
 * One planned change to one file: the file as read (null when absent) and
 * its new text, or no text when nothing changes. Planning only reads, so a
 * command plans every file it will touch, and a file it cannot edit stops
 * it, before `writeEdits` writes any of them.
 */
export interface Edit {
  path: string;
  change: Change;
  before: string | null;
  text?: string;
}

/** Writes each planned change, backing a file up before its first change. */
export async function writeEdits(edits: readonly Edit[]) {
  for (const { path, before, text } of edits) {
    if (text === undefined) continue;
    mkdirSync(dirname(path), { recursive: true });
    // The file as it was, once, before Pymtheg changes it. An existing name
    // there (even a link) is kept, and a copy never follows one.
    const backup = path + ".pymtheg-backup";
    if (before !== null && !present(backup))
      copyFileSync(path, backup, constants.COPYFILE_EXCL);
    await atomicWrite(path, text);
  }
}

/** Refusal of a file whose shape this does not edit; nothing is written. */
const cannotEdit = (path: string, why: string) =>
  new ConfigError(
    `can't safely edit ${path} (${why}), so it was left as it is`,
  );

/**
 * The object at `key`, walking down from `root`. When `create`, an absent
 * part is added; a part holding anything else is refused, never replaced.
 */
function objectAt(
  root: Json,
  key: readonly string[],
  create: boolean,
  path: string,
) {
  let here: Json = root;
  for (const part of key) {
    const next = here[part];
    if (!isObject(next)) {
      if (!create) return undefined;
      if (next !== undefined)
        throw cannotEdit(path, `"${part}" is not an object`);
      here[part] = {};
    }
    here = here[part] as Json;
  }
  return here;
}

export function jsonEntry(path: string, key: readonly string[]): unknown {
  const read = readJson(path);
  return read ? objectAt(read.value, key, false, path)?.[SERVER] : undefined;
}

/** `value` as the file's new text, keeping its indentation. */
const jsonEdit = (
  path: string,
  read: { text: string } | null,
  value: Json,
  change: Change,
): Edit => ({
  path,
  change,
  before: read?.text ?? null,
  text: JSON.stringify(value, null, read ? indentOf(read.text) : "  ") + "\n",
});

export function putJson(
  path: string,
  key: readonly string[],
  entry: object,
  extra: Json = {},
): Edit {
  const read = readJson(path);
  const value = read?.value ?? { ...extra };
  const servers = objectAt(value, key, true, path)!;
  if (JSON.stringify(servers[SERVER]) === JSON.stringify(entry))
    return { path, change: "unchanged", before: read?.text ?? null };
  const had = SERVER in servers;
  servers[SERVER] = entry;
  return jsonEdit(path, read, value, read && had ? "updated" : "created");
}

export function dropJson(path: string, key: readonly string[]): Edit {
  const read = readJson(path);
  const servers = read && objectAt(read.value, key, false, path);
  if (!read || !servers || !(SERVER in servers))
    return { path, change: "absent", before: read?.text ?? null };
  delete servers[SERVER];
  return jsonEdit(path, read, read.value, "removed");
}

/** Claude Code's auto-allow rule for every Pymtheg tool, in its settings. */
const ALLOW = `mcp__${SERVER}__*`;

/** The settings' allow list, or undefined when it has none. */
function allowList(path: string, value: Json, create: boolean) {
  const permissions = objectAt(value, ["permissions"], create, path);
  if (permissions?.allow !== undefined && !Array.isArray(permissions.allow))
    throw cannotEdit(path, `"permissions.allow" is not a list`);
  return { permissions, allow: permissions?.allow as unknown[] | undefined };
}

export function putAllow(path: string): Edit {
  const read = readJson(path);
  const value = read?.value ?? {};
  const { permissions, allow = [] } = allowList(path, value, true);
  if (allow.includes(ALLOW))
    return { path, change: "unchanged", before: read?.text ?? null };
  permissions!.allow = [...allow, ALLOW];
  return jsonEdit(path, read, value, read ? "updated" : "created");
}

export function dropAllow(path: string): Edit {
  const read = readJson(path);
  const { permissions, allow } = read
    ? allowList(path, read.value, false)
    : { permissions: undefined, allow: undefined };
  if (!read || !allow?.includes(ALLOW))
    return { path, change: "absent", before: read?.text ?? null };
  permissions!.allow = allow.filter((rule) => rule !== ALLOW);
  return jsonEdit(path, read, read.value, "removed");
}

// Codex: `[mcp_servers.pymtheg]` and its sub-tables, edited as text.
const HEADER =
  /^\s*\[\s*mcp_servers\s*\.\s*(?:pymtheg|"pymtheg")\s*(?:\.[^\]]*)?\]\s*(?:#.*)?$/;
const ANY_HEADER = /^\s*\[/;
// Any other spelling of the server's keys (`["mcp_servers"."pymtheg"]`,
// `pymtheg.command = …` under [mcp_servers], an inline table) is refused:
// editing beside it would define the server twice.
const q = `["']?`;
const OTHER_HEADER = new RegExp(
  String.raw`^\s*\[\[?\s*${q}mcp_servers${q}\s*\.\s*${q}pymtheg\b`,
);
const SERVERS_HEADER = new RegExp(
  String.raw`^\s*\[\s*${q}mcp_servers${q}\s*\]`,
);
const SERVER_KEY = new RegExp(String.raw`^\s*${q}pymtheg${q}\s*[.=]`);
const ROOT_KEY = new RegExp(
  String.raw`^\s*${q}mcp_servers${q}\s*(?:\.\s*${q}pymtheg${q}\s*[.=]|=.*\bpymtheg\b)`,
);

/** Whether the file writes Pymtheg's server in a form other than its own tables. */
function otherSpelling(lines: readonly string[]) {
  let table: "root" | "servers" | "other" = "root";
  return lines.some((line) => {
    if (ANY_HEADER.test(line)) {
      table = SERVERS_HEADER.test(line) ? "servers" : "other";
      return !HEADER.test(line) && OTHER_HEADER.test(line);
    }
    return (
      (table === "servers" && SERVER_KEY.test(line)) ||
      (table === "root" && ROOT_KEY.test(line))
    );
  });
}

/** The lines before, of, and after Pymtheg's tables. */
function tomlParts(text: string, path: string) {
  const lines = text.split("\n");
  if (otherSpelling(lines))
    throw cannotEdit(
      path,
      "the pymtheg server is written in a form this does not edit",
    );
  const start = lines.findIndex((line) => HEADER.test(line));
  if (start < 0) return null;
  let end = start + 1;
  while (
    end < lines.length &&
    (!ANY_HEADER.test(lines[end]!) || HEADER.test(lines[end]!))
  )
    end++;
  return {
    before: lines.slice(0, start),
    table: lines.slice(start, end),
    after: lines.slice(end),
  };
}

const tomlKeys = (launch: Launch) => ({
  command: `command = ${JSON.stringify(launch.command)}`,
  args: `args = [${launch.args.map((a) => JSON.stringify(a)).join(", ")}]`,
});

export function tomlEntry(path: string): string | undefined {
  if (!existsSync(path)) return undefined;
  return tomlParts(readFileSync(path, "utf8"), path)?.table.join("\n");
}

/** Pymtheg's own table header, without its sub-tables. */
const MAIN_HEADER =
  /^\s*\[\s*mcp_servers\s*\.\s*(?:pymtheg|"pymtheg")\s*\]\s*(?:#.*)?$/;

/** The bracket depth after `line`, outside strings and comments. */
function bracketDepth(line: string, depth: number, path: string) {
  if (/"""|'''/.test(line))
    throw cannotEdit(path, "a pymtheg value is a multi-line string");
  for (let i = 0; i < line.length; i++) {
    const c = line[i];
    if (c === "#") break;
    if (c === '"') {
      for (i++; i < line.length && line[i] !== '"'; i++)
        if (line[i] === "\\") i++;
    } else if (c === "'") {
      const close = line.indexOf("'", i + 1);
      i = close < 0 ? line.length : close;
    } else if (c === "[" || c === "{") depth++;
    else if (c === "]" || c === "}") depth--;
  }
  return depth;
}

/** The first and last line of `key = value` in a table's body, if it is there. */
function keySpan(body: readonly string[], key: string, path: string) {
  const at = new RegExp(String.raw`^\s*${q}${key}${q}\s*=`);
  const start = body.findIndex((line) => at.test(line));
  if (start < 0) return undefined;
  let depth = 0;
  for (let i = start; i < body.length; i++) {
    depth = bracketDepth(
      i === start ? body[i]!.replace(at, "") : body[i]!,
      depth,
      path,
    );
    if (depth <= 0) return { start, count: i - start + 1 };
  }
  throw cannotEdit(path, `its pymtheg ${key} value does not end`);
}

/**
 * Adds Pymtheg's table, or sets only its `command` and `args`: every other
 * key and sub-table the user wrote there (`env`, timeouts) stays.
 */
export function putToml(path: string, launch: Launch): Edit {
  const before = existsSync(path) ? readFileSync(path, "utf8") : null;
  const keys = tomlKeys(launch);
  const lines = before === null ? [] : before.split("\n");
  if (before !== null) tomlParts(before, path); // refuses other spellings
  const main = lines.findIndex((line) => MAIN_HEADER.test(line));
  if (main < 0) {
    const base = (before ?? "").replace(/\n*$/, "");
    const table = [`[mcp_servers.${SERVER}]`, keys.command, keys.args];
    const text = (base ? base + "\n\n" : "") + table.join("\n") + "\n";
    return { path, change: "created", before, text };
  }
  let end = main + 1;
  while (end < lines.length && !ANY_HEADER.test(lines[end]!)) end++;
  const body = lines.slice(main + 1, end);
  const missing: string[] = [];
  for (const key of ["command", "args"] as const) {
    const span = keySpan(body, key, path);
    if (span) body.splice(span.start, span.count, keys[key]);
    else missing.push(keys[key]);
  }
  const text = [
    ...lines.slice(0, main + 1),
    ...missing,
    ...body,
    ...lines.slice(end),
  ].join("\n");
  return text === before
    ? { path, change: "unchanged", before }
    : { path, change: "updated", before, text };
}

export function dropToml(path: string): Edit {
  if (!existsSync(path)) return { path, change: "absent", before: null };
  const before = readFileSync(path, "utf8");
  const parts = tomlParts(before, path);
  if (!parts) return { path, change: "absent", before };
  // Remove the table and the blank lines that separated it.
  while (parts.before.length && !parts.before.at(-1)!.trim())
    parts.before.pop();
  while (parts.after.length && !parts.after[0]!.trim()) parts.after.shift();
  const text = [
    ...parts.before,
    ...(parts.before.length && parts.after.length ? [""] : []),
    ...parts.after,
  ].join("\n");
  return {
    path,
    change: "removed",
    before,
    text: text.endsWith("\n") || !text ? text : text + "\n",
  };
}
