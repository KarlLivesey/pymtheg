// SPDX-License-Identifier: MIT
/** What a save over MCP says of who made it: the tool, and the program that is
 * connected, by the name it gave itself. Nobody checks that name, and nothing
 * decides by it. */
import type { AgentWorkspace } from "./workspace.js";

const connected = new WeakMap<AgentWorkspace, () => string | undefined>();
/** `name` is asked at each save: it is told only once the program has greeted. */
export function knowAgent(
  workspace: AgentWorkspace,
  name: () => string | undefined,
) {
  connected.set(workspace, name);
}

/** "Saved by claude-code over MCP (plan_versions)". */
export function savedOver(
  workspace: AgentWorkspace,
  tool: string,
  did: "Saved" | "Restored" = "Saved",
): string {
  const name = plain(connected.get(workspace)?.() ?? "");
  return `${did}${name ? ` by ${name}` : ""} over MCP (${tool})`;
}
const longest = 60;
/** One short line, without what the sentence around it is read by. */
function plain(name: string) {
  const line = name.replace(/[\p{C}\p{Z}()]+/gu, " ").trim();
  return line.length > longest ? `${line.slice(0, longest - 1).trim()}…` : line;
}
