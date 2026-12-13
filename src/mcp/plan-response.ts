// SPDX-License-Identifier: MIT
/** The plan_versions reply budget covers both MCP representations. */
import type { CallToolResult } from "@modelcontextprotocol/server";
import { agentLimits } from "./limits.js";

export function output(value: Record<string, unknown>, isError = false) {
  const body = { viewSchema: "pymtheg.agent/v1", ...value };
  const result: CallToolResult = {
    ...(isError ? { isError: true } : {}),
    content: [{ type: "text", text: JSON.stringify(body) }],
    structuredContent: body,
  };
  return result;
}

/** Shorten a page in the original snapshot. Its continuation starts at
 * the first unsent item. Never return an empty page to retry forever. */
export function fitPlanPage<T>(
  items: T[],
  offset: number,
  total: number,
  render: (page: T[], nextOffset: number | null) => CallToolResult,
  tooLarge: () => CallToolResult,
) {
  for (;;) {
    const end = offset + items.length;
    const result = render(items, end < total ? end : null);
    if (
      Buffer.byteLength(JSON.stringify(result)) <= agentLimits.linkResponseBytes
    )
      return result;
    if (items.length <= 1) return tooLarge();
    items = items.slice(0, Math.floor(items.length / 2));
  }
}

/** Reads have no plan change to reconcile. For a single large record
 * give the caller an architecture read pinned to the revision we used. */
export function oversizedRead(
  action: string,
  record?: { id: string; revision: string },
) {
  return output(
    {
      error: {
        code: "response-too-large",
        message: `The plan_versions ${action} response exceeds 64 KiB.`,
        retryable: false,
        action: record
          ? "Pass recordRead to read_architecture for the saved record. Use pymtheg plan item RECORD [VERSION] --json for planning details."
          : action === "status"
            ? "Reduce versionsLimit or use pymtheg plan status [VERSION] --all --json to stream the items."
            : "Request fewer results with limit.",
      },
      ...(record ? { recordRead: { section: "record", ...record } } : {}),
    },
    true,
  );
}
