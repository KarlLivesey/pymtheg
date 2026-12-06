// SPDX-License-Identifier: MIT
// The coding agents `pymtheg install` adds Pymtheg's MCP server to: where
// each keeps its MCP configuration (globally, for the user, or locally, in
// the project) and the shape of one server entry there. Each agent's file
// and format follow its own documentation. Plain records; the writing is in
// config-files.ts.
import { existsSync } from "node:fs";
import { homedir } from "node:os";
import { join } from "node:path";

export type Location = "global" | "local";

/** How a file holds MCP servers. */
export type ConfigFormat =
  /** JSON with a `mcpServers` object (Claude Code, Cursor, Gemini CLI). */
  | { kind: "json"; key: readonly string[]; entry: (c: Launch) => object }
  /** Codex CLI's TOML: one `[mcp_servers.<name>]` table. */
  | { kind: "toml" };

/** How an agent starts the server. */
export interface Launch {
  command: string;
  args: string[];
}

export interface Target {
  id: string;
  name: string;
  /** The MCP configuration file, or null when the location is not offered. */
  file: (location: Location, env: InstallEnv) => string | null;
  format: ConfigFormat;
  /** Signals that the agent is on this machine: a folder or a program. */
  detect: (env: InstallEnv) => boolean;
  /** Claude Code only: its settings file, for the auto-allow rule. */
  permissions?: (location: Location, env: InstallEnv) => string;
  /** Arguments the agent expands for the opened project, if it needs them. */
  projectArgument?: string;
}

/** Where things are: the user's home, the project, the program search path. */
export interface InstallEnv {
  home: string;
  project: string;
  platform: NodeJS.Platform;
  appData: string | undefined;
  xdgConfig: string | undefined;
  onPath: (program: string) => boolean;
}

export function installEnv(project: string): InstallEnv {
  const home = process.env.HOME || homedir();
  const dirs = (process.env.PATH ?? "").split(
    process.platform === "win32" ? ";" : ":",
  );
  return {
    home,
    project,
    platform: process.platform,
    appData: process.env.APPDATA,
    xdgConfig: process.env.XDG_CONFIG_HOME,
    onPath: (program) =>
      dirs.some(
        (dir) =>
          dir &&
          (existsSync(join(dir, program)) ||
            existsSync(join(dir, program + ".exe")) ||
            existsSync(join(dir, program + ".cmd"))),
      ),
  };
}

const xdg = (env: InstallEnv) => env.xdgConfig || join(env.home, ".config");
const mcpServers = {
  kind: "json",
  key: ["mcpServers"],
  entry: (c: Launch) => ({ type: "stdio", command: c.command, args: c.args }),
} as const;

/** VS Code's user folder on each platform. */
function vscodeUser(env: InstallEnv): string {
  if (env.platform === "darwin")
    return join(env.home, "Library/Application Support/Code/User");
  if (env.platform === "win32")
    return join(env.appData ?? join(env.home, "AppData/Roaming"), "Code/User");
  return join(xdg(env), "Code/User");
}

export const targets: readonly Target[] = [
  {
    id: "claude",
    name: "Claude Code",
    file: (location, env) =>
      location === "global"
        ? join(env.home, ".claude.json")
        : join(env.project, ".mcp.json"),
    format: mcpServers,
    detect: (env) =>
      env.onPath("claude") ||
      existsSync(join(env.home, ".claude")) ||
      existsSync(join(env.home, ".claude.json")),
    permissions: (location, env) =>
      join(
        location === "global" ? env.home : env.project,
        ".claude/settings.json",
      ),
  },
  {
    id: "codex",
    name: "Codex CLI",
    file: (location, env) =>
      join(
        location === "global" ? env.home : env.project,
        ".codex/config.toml",
      ),
    format: { kind: "toml" },
    detect: (env) =>
      env.onPath("codex") || existsSync(join(env.home, ".codex")),
  },
  {
    id: "cursor",
    name: "Cursor",
    file: (location, env) =>
      join(location === "global" ? env.home : env.project, ".cursor/mcp.json"),
    format: mcpServers,
    detect: (env) =>
      env.onPath("cursor") || existsSync(join(env.home, ".cursor")),
    // Cursor starts servers outside the project; it expands this variable.
    projectArgument: "${workspaceFolder}",
  },
  {
    id: "gemini",
    name: "Gemini CLI",
    file: (location, env) =>
      join(
        location === "global" ? env.home : env.project,
        ".gemini/settings.json",
      ),
    format: mcpServers,
    detect: (env) =>
      env.onPath("gemini") || existsSync(join(env.home, ".gemini")),
  },
  {
    id: "vscode",
    name: "VS Code (GitHub Copilot)",
    file: (location, env) =>
      location === "global"
        ? join(vscodeUser(env), "mcp.json")
        : join(env.project, ".vscode/mcp.json"),
    format: {
      kind: "json",
      key: ["servers"],
      entry: (c) => ({ type: "stdio", command: c.command, args: c.args }),
    },
    detect: (env) => env.onPath("code") || existsSync(vscodeUser(env)),
  },
  {
    id: "opencode",
    name: "opencode",
    // opencode reads opencode.jsonc too; an existing one is the file to edit.
    file: (location, env) => {
      const base =
        location === "global" ? join(xdg(env), "opencode") : env.project;
      const jsonc = join(base, "opencode.jsonc");
      return existsSync(jsonc) ? jsonc : join(base, "opencode.json");
    },
    format: {
      kind: "json",
      key: ["mcp"],
      entry: (c) => ({
        type: "local",
        command: [c.command, ...c.args],
        enabled: true,
      }),
    },
    detect: (env) =>
      env.onPath("opencode") || existsSync(join(xdg(env), "opencode")),
  },
];

export const targetIds = targets.map((t) => t.id);
