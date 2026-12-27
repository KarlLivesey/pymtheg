// SPDX-License-Identifier: MIT
/** The plan's questions in Studio: the list, one of them, and an answer. What
 * a question is and whose turn it is, is architecture/question*.ts. */
import { z } from "zod";
import { PlanVersionError } from "../architecture/plan-versions.js";
import { replySchema } from "../architecture/question.js";
import { answerQuestion } from "../architecture/questions-change.js";
import { listQuestions, readQuestion } from "../architecture/questions-read.js";
import { personInStudio } from "../architecture/recent-saves.js";
import { nameInGit } from "../project/git-name.js";
import type { AnswerResult } from "./questions-protocol.js";
import { abortOnClose, body, type StudioRoute } from "./server-http.js";
import { planVersionStudioError } from "./server-plan-versions.js";
import { StudioError } from "./service.js";

const answerSchema = z
  .object({
    question: z.string().min(1).max(120),
    reply: replySchema,
    seen: z.number().int().min(0),
    evenIfBuilt: z.boolean().optional(),
    /** Asked for where Git has no name for whoever is here. */
    by: z.string().trim().min(1).max(120).optional(),
  })
  .strict();
const pageSchema = z.object({
  question: z.string().max(120).default(""),
  offset: z.coerce.number().int().min(0).default(0),
  limit: z.coerce.number().int().min(1).max(500).default(20),
});
function pageOf(url: URL) {
  const page = pageSchema.safeParse(Object.fromEntries(url.searchParams));
  if (!page.success) throw new StudioError(400, "Choose a page of questions.");
  return page.data;
}

export async function questionsRoute({
  req,
  res,
  url,
  service,
  send,
}: StudioRoute): Promise<boolean> {
  if (!url.pathname.startsWith("/api/questions")) return false;
  const { signal } = abortOnClose(res);
  const { root } = service;
  const input = { root, signal };
  const name = await nameInGit(root, signal);
  const you = { is: "person" as const, ...(name ? { name } : {}) };
  try {
    if (req.method === "GET" && url.pathname === "/api/questions")
      return send({
        ...(await listQuestions({ ...input, you, ...pageOf(url) })),
        you: name ?? null,
      });
    if (req.method === "GET" && url.pathname === "/api/questions/one") {
      const detail = await readQuestion({
        ...input,
        ...pageOf(url),
        you,
      });
      return send({ ...detail, you: name ?? null });
    }
    if (req.method === "POST" && url.pathname === "/api/questions/answer") {
      const parsed = answerSchema.safeParse(await body(req));
      if (!parsed.success)
        throw new StudioError(400, "This is no answer to a question.");
      const { by = name, evenIfBuilt = false, ...answer } = parsed.data;
      if (!by) throw new StudioError(400, "Say who you are first.");
      const result: AnswerResult = {
        saved: await answerQuestion({
          ...input,
          ...answer,
          evenIfBuilt,
          by: { name: by, is: "person" },
          access: service.architecture,
          source: personInStudio,
        }),
      };
      return send(result);
    }
  } catch (error) {
    if (error instanceof PlanVersionError) {
      const { code, message } = error;
      if (code === "answer-is-built" || code === "conflict") {
        const result: AnswerResult = { refused: code, message };
        return send(result);
      }
    }
    throw planVersionStudioError(error);
  }
  return false;
}
