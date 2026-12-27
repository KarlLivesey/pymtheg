// SPDX-License-Identifier: MIT
/** Adds what is new among the questions to the answers of a tool an agent works
 * with (architecture/questions-news.ts). It never disturbs: an error, an answer
 * without room and questions that cannot be read are left as they are. */
import type { CallToolResult } from "@modelcontextprotocol/server";
import { projectRoot } from "../architecture/code-links-store.js";
import { newsFor } from "../architecture/questions-news.js";
import { agentLimits } from "./limits.js";
import { output } from "./plan-response.js";
import type { AgentWorkspace } from "./workspace.js";

/** What the lines take at most, in both forms of an answer. */
const room = 4096;

export const tellingNews =
  <Asked, Context extends { mcpReq: { signal: AbortSignal } }>(
    { news, root }: AgentWorkspace,
    answer: (asked: Asked, context: Context) => Promise<CallToolResult>,
  ) =>
  async (asked: Asked, context: Context): Promise<CallToolResult> => {
    const result = await answer(asked, context),
      { structuredContent, isError } = result;
    const bytes = Buffer.byteLength(JSON.stringify(result));
    if (
      isError ||
      !structuredContent ||
      bytes > agentLimits.linkResponseBytes - room
    )
      return result;
    const lines = await projectRoot(root)
      .then((root) => newsFor(news, { root, signal: context.mcpReq.signal }))
      .catch(() => []);
    return lines.length
      ? output({ ...structuredContent, news: lines, newsFrom: "questions" })
      : result;
  };
