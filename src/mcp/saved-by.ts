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

/** What the program that is connected calls itself; empty until it greeted. */
export const agentNameOf = (workspace: AgentWorkspace) =>
  plain(connected.get(workspace)?.() ?? "");

/** "Saved by claude-code over MCP (plan_versions)". */
export function savedOver(
  workspace: AgentWorkspace,
  tool: string,
  did: "Saved" | "Restored" = "Saved",
): string {
  const name = agentNameOf(workspace);
  return `${did}${name ? ` by ${name}` : ""} over MCP (${tool})`;
}
const longest = 60;
/** One short line, without what the sentence around it is read by; cut between
 * two characters as one sees them. */
function plain(name: string) {
  const line = name.replace(/[\p{C}\p{Z}()]+/gu, " ").trim(),
    letters = Array.from(
      new Intl.Segmenter().segment(line),
      (one) => one.segment,
    );
  return letters.length > longest
    ? `${letters
        .slice(0, longest - 1)
        .join("")
        .trim()}…`
    : line;
}
