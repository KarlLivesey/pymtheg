// SPDX-License-Identifier: MIT
// The entry an agent's configuration gets for Pymtheg's server: how it starts,
// how it is written there, and whether it is there already. Nothing here writes
// a file.
import { identity } from "../shared/identity.js";
import { packageVersion } from "../shared/package-version.js";
import { editablePath, jsonEntry, tomlEntry } from "./config-files.js";
import type { InstallEnv, Launch, Location, Target } from "./targets.js";

/** How agents start the server: `pymtheg mcp` when it is installed, else npx at this version. */
export function launchFor(target: Target, env: InstallEnv): Launch {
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

/** A path as a person reads it: the home folder as `~`. */
export const shown = (path: string, env: InstallEnv) =>
  path.startsWith(env.home + "/") ? "~" + path.slice(env.home.length) : path;

/** The entry alone, as the agent's own file has it. */
export function entryText({ format }: Target, launch: Launch): string {
  if (format.kind === "toml")
    return `[mcp_servers.pymtheg]\ncommand = ${JSON.stringify(launch.command)}\nargs = [${launch.args.map((a) => JSON.stringify(a)).join(", ")}]\n`;
  const value: Record<string, unknown> = {};
  let here = value;
  for (const part of format.key)
    here = here[part] = {} as Record<string, unknown>;
  here.pymtheg = format.entry(launch);
  return JSON.stringify(value, null, 2) + "\n";
}
export const configSnippet = (
  target: Target,
  location: Location,
  env: InstallEnv,
) =>
  `# Add to ${target.file(location, env)!}\n\n${entryText(target, launchFor(target, env))}`;

/** A file at `location`, checked for editing (a project's stays inside it). */
export const checked = (file: string, location: Location, env: InstallEnv) =>
  editablePath(file, location === "local" ? env.project : undefined);

/** Whether the agent has an entry for Pymtheg there. Only reads. */
export function configured(
  target: Target,
  location: Location,
  env: InstallEnv,
) {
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
