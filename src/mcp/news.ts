// SPDX-License-Identifier: MIT
/** Adds what is new among the questions to the answers of a tool an agent works
 * with (architecture/questions-news.ts). It never disturbs: an error, an answer
 * without room and questions that cannot be read are left as they are. */
import type { CallToolResult } from "@modelcontextprotocol/server";
import { projectRoot } from "../architecture/code-links-store.js";
import { newsFor, toldThem } from "../architecture/questions-news.js";
import { agentLimits } from "./limits.js";
import { output } from "./plan-response.js";
import type { AgentWorkspace } from "./workspace.js";

export const tellingNews =
  <Asked, Context extends { mcpReq: { signal: AbortSignal } }>(
    /** Read at each call: a server started without a folder opens it later. */
    workspace: AgentWorkspace,
    answer: (asked: Asked, context: Context) => Promise<CallToolResult>,
  ) =>
  async (asked: Asked, context: Context): Promise<CallToolResult> => {
    const result = await answer(asked, context),
      { structuredContent, isError } = result,
      { news } = workspace,
      { signal } = context.mcpReq;
    if (isError || !structuredContent) return result;
    const { lines, pieces } = await projectRoot(workspace.root)
      .then((root) => newsFor(news, { root, signal }))
      .catch(() => ({ lines: [], pieces: [] }));
    if (!lines.length || signal.aborted) return result;
    const more = output({
      ...structuredContent,
      news: lines,
      newsFrom: "questions",
    });
    // Without room they are told another time.
    if (
      Buffer.byteLength(JSON.stringify(more)) > agentLimits.linkResponseBytes
    )
      return result;
    toldThem(news, pieces);
    return more;
  };
