// SPDX-License-Identifier: MIT
// `pymtheg install` and `pymtheg uninstall`: add Pymtheg's MCP server to the
// user's coding agents (or remove only Pymtheg's entries). One line per
// agent says what happened. The server finds the project the agent is
// opened in (the client's roots, else its working folder), so one global
// entry serves every project.
import { spawnSync } from "node:child_process";
import { createInterface } from "node:readline/promises";
import { identity } from "../shared/identity.js";
import { packageVersion } from "../shared/package-version.js";
import { cliCommand } from "../install/on-path.js";
import {
  ConfigError,
  dropAllow,
  dropJson,
  dropToml,
  editablePath,
  jsonEntry,
  putAllow,
  putJson,
  putToml,
  tomlEntry,
  writeEdits,
  type Edit,
} from "../install/config-files.js";
import {
  installEnv,
  targetIds,
  targets,
  type InstallEnv,
  type Launch,
  type Location,
  type Target,
} from "../install/targets.js";

interface Options {
  targets?: string;
  location?: Location;
  yes: boolean;
  init: boolean;
  permissions: boolean;
  printConfig?: string;
  refresh: boolean;
}

function parse(args: readonly string[]): Options {
  const options: Options = {
    yes: false,
    init: false,
    permissions: true,
    refresh: false,
  };
  for (let i = 0; i < args.length; i++) {
    const arg = args[i]!;
    const value = () => {
      const next = args[++i];
      if (next === undefined || next.startsWith("-"))
        throw Error(`${arg} needs a value`);
      return next;
    };
    if (arg === "-t" || arg === "--target") options.targets = value();
    else if (arg === "-l" || arg === "--location") {
      const where = value();
      if (where !== "global" && where !== "local")
        throw Error("--location is global or local");
      options.location = where;
    } else if (arg === "-y" || arg === "--yes") options.yes = true;
    else if (arg === "-i" || arg === "--init") options.init = true;
    else if (arg === "--no-permissions") options.permissions = false;
    else if (arg === "--print-config") options.printConfig = value();
    else if (arg === "--refresh") options.refresh = true;
    else throw Error(`Unknown install option ${arg}`);
  }
  return options;
}

/** How agents start the server: `pymtheg mcp` when it is installed, else npx at this version. */
function launchFor(target: Target, env: InstallEnv): Launch {
  const base: Launch = env.onPath(identity.cli)
    ? { command: identity.cli, args: ["mcp"] }
    : {
        command: "npx",
        args: ["-y", `${identity.cli}@${packageVersion}`, "mcp"],
      };
  return target.projectArgument
    ? { ...base, args: [...base.args, target.projectArgument] }
    : base;
}

function selected(spec: string, env: InstallEnv): Target[] {
  if (spec === "none") return [];
  if (spec === "all") return [...targets];
  if (spec === "auto") return targets.filter((t) => t.detect(env));
  const ids = spec
    .split(",")
    .map((s) => s.trim())
    .filter(Boolean);
  const unknown = ids.filter((id) => !targetIds.includes(id));
  if (unknown.length)
    throw Error(
      `Unknown agent ${unknown.join(", ")}. Agents: ${targetIds.join(", ")}`,
    );
  return targets.filter((t) => ids.includes(t.id));
}

const shown = (path: string, env: InstallEnv) =>
  path.startsWith(env.home + "/") ? "~" + path.slice(env.home.length) : path;

export function configSnippet(
  target: Target,
  location: Location,
  env: InstallEnv,
) {
  const file = target.file(location, env)!;
  const launch = launchFor(target, env);
  if (target.format.kind === "toml")
    return `# Add to ${file}\n\n[mcp_servers.pymtheg]\ncommand = ${JSON.stringify(launch.command)}\nargs = [${launch.args.map((a) => JSON.stringify(a)).join(", ")}]\n`;
  const value: Record<string, unknown> = {};
  let here = value;
  for (const part of target.format.key)
    here = here[part] = {} as Record<string, unknown>;
  here.pymtheg = target.format.entry(launch);
  return `# Add to ${file}\n\n${JSON.stringify(value, null, 2)}\n`;
}

/** A file at `location`, checked for editing (a project's stays inside it). */
const checked = (file: string, location: Location, env: InstallEnv) =>
  editablePath(file, location === "local" ? env.project : undefined);

function configured(target: Target, location: Location, env: InstallEnv) {
  let file = target.file(location, env);
  if (!file) return false;
  try {
    file = checked(file, location, env);
    return target.format.kind === "toml"
      ? tomlEntry(file) !== undefined
      : jsonEntry(file, target.format.key) !== undefined;
  } catch {
    return false;
  }
}

async function installOne(
  target: Target,
  location: Location,
  env: InstallEnv,
  permissions: boolean,
): Promise<string> {
  const file = checked(target.file(location, env)!, location, env);
  const launch = launchFor(target, env);
  // Every file is read and checked before any is written: all or none.
  const server =
    target.format.kind === "toml"
      ? putToml(file, launch)
      : putJson(
          file,
          target.format.key,
          target.format.entry(launch),
          target.id === "opencode"
            ? { $schema: "https://opencode.ai/config.json" }
            : {},
        );
  const allow =
    target.permissions && permissions
      ? putAllow(checked(target.permissions(location, env), location, env))
      : undefined;
  await writeEdits(allow ? [server, allow] : [server]);
  const lines = [
    `${server.change === "unchanged" ? "=" : "✓"} ${target.name}: ${
      server.change === "unchanged"
        ? "already present in"
        : server.change === "updated"
          ? "updated in"
          : "added to"
    } ${shown(file, env)}`,
  ];
  if (allow && allow.change !== "unchanged")
    lines.push(
      `  Pymtheg's tools are allowed without asking: ${shown(allow.path, env)}`,
    );
  return lines.join("\n");
}

/**
 * Removal of each of Pymtheg's entries for an agent at one location (its
 * server, and Claude Code's allow rule, each on its own), planned without
 * writing. Throws when a file it would touch cannot be edited.
 */
function removals(target: Target, location: Location, env: InstallEnv) {
  const given = target.file(location, env);
  if (!given) return [];
  const file = checked(given, location, env);
  const edits: Edit[] = [
    target.format.kind === "toml"
      ? dropToml(file)
      : dropJson(file, target.format.key),
  ];
  if (target.permissions)
    edits.push(
      dropAllow(checked(target.permissions(location, env), location, env)),
    );
  return edits.filter((edit) => edit.change === "removed");
}

/** Where Pymtheg has entries for an agent: each location, or why a file could not be read. */
function configuredIn(target: Target, env: InstallEnv, only?: Location) {
  const found: { location: Location; files: string[] }[] = [];
  const unreadable: string[] = [];
  for (const location of only ? [only] : (["global", "local"] as const)) {
    try {
      const edits = removals(target, location, env);
      if (edits.length)
        found.push({ location, files: edits.map((edit) => edit.path) });
    } catch (error) {
      if (!(error instanceof ConfigError)) throw error;
      unreadable.push(error.message);
    }
  }
  return { found, unreadable };
}

async function uninstallOne(
  target: Target,
  location: Location,
  env: InstallEnv,
): Promise<string> {
  // Planned again after the question, so a change made meanwhile is kept.
  const edits = removals(target, location, env);
  await writeEdits(edits);
  return `✓ ${target.name}: removed from ${edits.map((edit) => shown(edit.path, env)).join(" and ")}`;
}

/**
 * `pymtheg uninstall`: removes Pymtheg's entries from every agent that has
 * them, globally and in this folder (or only `--location`), after one
 * question unless `--yes`. Project data is never touched.
 */
async function uninstallCommand(options: Options, env: InstallEnv) {
  const out = (line: string) => process.stdout.write(line + "\n");
  const chosen = selected(options.targets ?? "all", env);
  const plan = chosen.map((target) => ({
    target,
    ...configuredIn(target, env, options.location),
  }));
  const removing = plan.filter((p) => p.found.length);
  if (removing.length && !options.yes) {
    if (!(process.stdin.isTTY && process.stderr.isTTY))
      throw Error("No terminal to ask on: pass --yes to remove the entries");
    const where = removing
      .flatMap((p) =>
        p.found.map(
          (f) =>
            `${p.target.name} (${f.files.map((file) => shown(file, env)).join(", ")})`,
        ),
      )
      .join(", ");
    const answer = await ask(`Remove Pymtheg from ${where}? [y/N] `);
    if (!/^y(es)?$/i.test(answer)) {
      out("Nothing removed.");
      return 0;
    }
  }
  let failed = false,
    changed = false;
  for (const { target, found, unreadable } of plan) {
    for (const message of unreadable) {
      failed = true;
      out(`✗ ${target.name}: ${message}; remove its pymtheg entry by hand`);
    }
    for (const { location } of found) {
      try {
        out(await uninstallOne(target, location, env));
        changed = true;
      } catch (error) {
        if (!(error instanceof ConfigError)) throw error;
        failed = true;
        out(`✗ ${target.name}: ${error.message}`);
      }
    }
    if (!found.length && !unreadable.length)
      out(`- ${target.name}: not configured`);
  }
  if (changed)
    out(
      "A changed file's earlier version is kept beside it as *.pymtheg-backup.",
    );
  out("Project data (.pymtheg/ folders) is never touched by uninstall.");
  return failed ? 3 : 0;
}

async function ask(question: string): Promise<string> {
  const prompt = createInterface({
    input: process.stdin,
    output: process.stderr,
  });
  try {
    return (await prompt.question(question)).trim();
  } finally {
    prompt.close();
  }
}

/** `pymtheg install` (or `uninstall` when `remove`). Returns the exit code. */
export async function installCommand(
  args: readonly string[],
  remove = false,
): Promise<number> {
  const options = parse(args);
  const env = installEnv(process.cwd());
  if (remove) return uninstallCommand(options, env);
  const out = (line: string) => process.stdout.write(line + "\n");
  if (options.printConfig) {
    const target = selected(options.printConfig, env)[0];
    if (!target) throw Error(`Unknown agent ${options.printConfig}`);
    out(configSnippet(target, options.location ?? "global", env));
    return 0;
  }
  const terminal = process.stdin.isTTY && process.stderr.isTTY;
  let location = options.location ?? (options.yes ? "global" : undefined);
  let spec =
    options.targets ??
    // Refresh looks at every agent; nothing new is added.
    (options.refresh ? "all" : options.yes ? "auto" : undefined);
  if (!spec || !location) {
    if (!terminal)
      throw Error(
        `No terminal to ask on: pass --yes (every detected agent, global), or --target and --location`,
      );
    if (!spec) {
      const found = targets.filter((t) => t.detect(env)).map((t) => t.id);
      out(
        `Agents: ${targetIds.join(", ")}. Found on this machine: ${found.join(", ") || "none"}.`,
      );
      spec =
        (await ask(
          `Add Pymtheg to which agents? [${found.join(",") || "none"}] `,
        )) ||
        found.join(",") ||
        "none";
    }
    if (!location)
      location =
        (await ask(
          "Global (every project) or local (this project only)? [global] ",
        )) === "local"
          ? "local"
          : "global";
  }
  let chosen = selected(spec, env);
  if (options.refresh)
    // Only agents Pymtheg was already added to; never new ones.
    chosen = chosen.filter((t) => configured(t, location, env));
  if (!options.targets && !options.refresh)
    for (const t of targets)
      if (!chosen.includes(t))
        out(
          `- ${t.name}: ${t.detect(env) ? "not chosen" : "not detected"}, skipped`,
        );
  let failed = false,
    changed = false;
  for (const target of chosen) {
    try {
      const line = await installOne(target, location, env, options.permissions);
      if (line.startsWith("✓")) changed = true;
      out(line);
    } catch (error) {
      if (!(error instanceof ConfigError)) throw error;
      failed = true;
      out(
        `✗ ${target.name}: ${error.message}. Add it by hand: ${cliCommand()} install --print-config ${target.id}`,
      );
    }
  }
  if (options.refresh && !chosen.length)
    out("No agent has Pymtheg configured here; nothing to refresh.");
  if (changed)
    out(
      "A changed file's earlier version is kept beside it as *.pymtheg-backup.",
    );
  if (chosen.length && !options.refresh)
    out(
      `Next: cd your-project && ${cliCommand()} init, then start (or restart) your agent there.`,
    );
  if (options.init && !failed) {
    const init = spawnSync(process.execPath, [process.argv[1]!, "init", "."], {
      stdio: "inherit",
    });
    return init.status ?? 3;
  }
  return failed ? 3 : 0;
}
