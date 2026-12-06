// SPDX-License-Identifier: MIT
// Adding and removing one named MCP server entry in an agent's configuration
// file, leaving everything else as it was: other servers and settings are
// kept, JSON keeps its indentation and key order, and Codex's TOML is edited
// as text, so only Pymtheg's own table changes. A file is backed up before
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

async function write(path: string, before: string | null, text: string) {
  mkdirSync(dirname(path), { recursive: true });
  // The file as it was, once, before Pymtheg changes it. An existing name
  // there (even a link) is kept, and a copy never follows one.
  const backup = path + ".pymtheg-backup";
  if (before !== null && !present(backup))
    copyFileSync(path, backup, constants.COPYFILE_EXCL);
  await atomicWrite(path, text);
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

export async function putJson(
  path: string,
  key: readonly string[],
  entry: object,
  extra: Json = {},
): Promise<Change> {
  const read = readJson(path);
  const value = read?.value ?? { ...extra };
  const servers = objectAt(value, key, true, path)!;
  if (JSON.stringify(servers[SERVER]) === JSON.stringify(entry))
    return "unchanged";
  const had = SERVER in servers;
  servers[SERVER] = entry;
  const indent = read ? indentOf(read.text) : "  ";
  await write(
    path,
    read?.text ?? null,
    JSON.stringify(value, null, indent) + "\n",
  );
  return read && had ? "updated" : "created";
}

export async function dropJson(
  path: string,
  key: readonly string[],
): Promise<Change> {
  const read = readJson(path);
  const servers = read && objectAt(read.value, key, false, path);
  if (!read || !servers || !(SERVER in servers)) return "absent";
  delete servers[SERVER];
  await write(
    path,
    read.text,
    JSON.stringify(read.value, null, indentOf(read.text)) + "\n",
  );
  return "removed";
}

/** Claude Code's auto-allow rule for every Pymtheg tool, in its settings. */
const ALLOW = `mcp__${SERVER}__*`;
export async function putAllow(path: string): Promise<Change> {
  const read = readJson(path);
  const value = read?.value ?? {};
  const permissions = objectAt(value, ["permissions"], true, path)!;
  if (permissions.allow !== undefined && !Array.isArray(permissions.allow))
    throw cannotEdit(path, `"permissions.allow" is not a list`);
  const allow = (permissions.allow ?? []) as unknown[];
  if (allow.includes(ALLOW)) return "unchanged";
  permissions.allow = [...allow, ALLOW];
  const indent = read ? indentOf(read.text) : "  ";
  await write(
    path,
    read?.text ?? null,
    JSON.stringify(value, null, indent) + "\n",
  );
  return read ? "updated" : "created";
}
export async function dropAllow(path: string): Promise<Change> {
  const read = readJson(path);
  const permissions =
    read && objectAt(read.value, ["permissions"], false, path);
  const allow = permissions?.allow;
  if (!read || !Array.isArray(allow) || !allow.includes(ALLOW)) return "absent";
  permissions!.allow = allow.filter((rule) => rule !== ALLOW);
  await write(
    path,
    read.text,
    JSON.stringify(read.value, null, indentOf(read.text)) + "\n",
  );
  return "removed";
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

const tomlTable = (launch: Launch) =>
  [
    `[mcp_servers.${SERVER}]`,
    `command = ${JSON.stringify(launch.command)}`,
    `args = [${launch.args.map((a) => JSON.stringify(a)).join(", ")}]`,
  ].join("\n");

export function tomlEntry(path: string): string | undefined {
  if (!existsSync(path)) return undefined;
  return tomlParts(readFileSync(path, "utf8"), path)?.table.join("\n");
}

export async function putToml(path: string, launch: Launch): Promise<Change> {
  const before = existsSync(path) ? readFileSync(path, "utf8") : null;
  const table = tomlTable(launch);
  const parts = before === null ? null : tomlParts(before, path);
  if (parts && parts.table.join("\n").trimEnd() === table) return "unchanged";
  let text: string;
  if (parts) {
    // Keep a blank line between the table and what follows.
    const tail = parts.after.length ? ["", ...parts.after] : [];
    text = [...parts.before, table, ...tail].join("\n");
  } else {
    const base = (before ?? "").replace(/\n*$/, "");
    text = (base ? base + "\n\n" : "") + table + "\n";
  }
  await write(path, before, text);
  return parts ? "updated" : "created";
}

export async function dropToml(path: string): Promise<Change> {
  if (!existsSync(path)) return "absent";
  const before = readFileSync(path, "utf8");
  const parts = tomlParts(before, path);
  if (!parts) return "absent";
  // Remove the table and the blank lines that separated it.
  while (parts.before.length && !parts.before.at(-1)!.trim())
    parts.before.pop();
  while (parts.after.length && !parts.after[0]!.trim()) parts.after.shift();
  const text = [
    ...parts.before,
    ...(parts.before.length && parts.after.length ? [""] : []),
    ...parts.after,
  ].join("\n");
  await write(path, before, text.endsWith("\n") || !text ? text : text + "\n");
  return "removed";
}
