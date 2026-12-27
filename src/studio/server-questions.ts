// SPDX-License-Identifier: MIT
/** The plan's questions in Studio: the list, one of them, and what a person
 * does to it: asks, answers, takes that back, or writes something. What
 * a question is and whose turn it is, is architecture/question*.ts. */
import { z } from "zod";
import { PlanVersionError } from "../architecture/plan-versions.js";
import {
  askSchema,
  placeSchema,
  replySchema,
  wordsSchema,
} from "../architecture/question.js";
import {
  answerQuestion,
  askQuestion,
  takeBackAnswer,
  withdrawQuestion,
} from "../architecture/questions-change.js";
import {
  discardDrafts,
  draftOf,
  shareDraft,
} from "../architecture/questions-drafts.js";
import { listQuestions } from "../architecture/questions-list.js";
import {
  namesFeedback,
  readOne,
  writeUnder,
} from "../architecture/questions-and-feedback.js";
import {
  sayFeedback,
  takeBackFeedback,
  takeFeedback,
} from "../architecture/feedback-change.js";
import { readQuestion } from "../architecture/questions-read.js";
import { whyOf } from "../architecture/questions-why.js";
import { personInStudio } from "../architecture/recent-saves.js";
import { nameInGit } from "../project/git-name.js";
import type {
  AnswerResult,
  AskResult,
  DiscardResult,
  DraftResult,
  SayResult,
  ShareResult,
  TakeBackFeedbackResult,
  TakeBackResult,
  WithdrawResult,
  WriteResult,
} from "./questions-protocol.js";
import { abortOnClose, body, type StudioRoute } from "./server-http.js";
import { planVersionStudioError } from "./server-plan-versions.js";
import { StudioError } from "./service.js";

const own = {
  question: z.string().min(1).max(120),
  /** Asked for where Git has no name for whoever is here. */
  by: z.string().trim().min(1).max(120).optional(),
};
const change = {
  ...own,
  seen: z.number().int().min(0),
  evenIfBuilt: z.boolean().default(false),
};
const answerSchema = z.object({ ...change, reply: replySchema }).strict();
const takeBackSchema = z
  .object({ ...change, seen: change.seen.optional() })
  .strict();
const saySchema = z
  .object({
    by: own.by,
    words: wordsSchema,
    about: z.array(placeSchema).max(50).default([]),
  })
  .strict();
const questionSchema = z.object({ ask: askSchema, by: own.by }).strict();
const withdrawSchema = z.object(own).strict();
const messageSchema = z
  .object({
    ...own,
    words: wordsSchema.optional(),
    does: z.enum(["asks-back", "resolves", "opens"]).optional(),
    became: z.string().max(120).optional(),
  })
  .strict();
const draftSchema = z.object({ ...own, words: wordsSchema }).strict();
const drafts = z.array(z.string().min(1).max(20)).max(100);
const discardSchema = z.object({ ...own, drafts: drafts.min(1) }).strict();
const shareSchema = z
  .object({
    ...change,
    words: wordsSchema,
    as: z.enum(["answer", "remark", "asks-back"]),
    choice: z.string().max(40).optional(),
    drafts,
  })
  .strict();
const pageSchema = z.object({
  question: z.string().max(120).default(""),
  /** What it is asked of: why it is as it is. */
  about: z.string().trim().max(2000).default(""),
  /** Who looks, as they said, where Git has no name for them. */
  by: z.string().trim().max(120).default(""),
  /** With the first that waits for them, whole. */
  first: z.literal("1").optional(),
  /** With the feedback among the questions. */
  feedback: z.literal("1").optional(),
  offset: z.coerce.number().int().min(0).default(0),
  /** Where the page of its talk begins. */
  talkOffset: z.coerce.number().int().min(0).default(0),
  limit: z.coerce.number().int().min(1).max(500).default(20),
});
function pageOf(url: URL) {
  const page = pageSchema.safeParse(Object.fromEntries(url.searchParams));
  if (!page.success) throw new StudioError(400, "Choose a page of questions.");
  return page.data;
}

async function sent<T>(req: StudioRoute["req"], schema: z.ZodType<T>) {
  const parsed = schema.safeParse(await body(req));
  if (parsed.success) return parsed.data;
  throw new StudioError(400, "This cannot be done to a question.");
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
  const page = req.method === "GET" ? pageOf(url) : undefined;
  const youAre = name ?? page?.by;
  const you = { is: "person" as const, ...(youAre ? { name: youAre } : {}) };
  const forYou = { you: name ?? null, readAs: youAre || null };
  const whoDoes = (by = name) => {
    if (!by) throw new StudioError(400, "Say who you are first.");
    return { name: by, is: "person" as const };
  };
  const changing = {
    ...input,
    access: service.architecture,
    source: personInStudio,
  };
  try {
    if (page && url.pathname === "/api/questions") {
      if (page.feedback) await takeFeedback(input);
      const list = await listQuestions({
        ...input,
        ...page,
        you,
        ...(page.feedback ? {} : { only: "questions" as const }),
        withYours: true,
        withDrafts: true,
        withNames: true,
      });
      const waits =
        page.first &&
        list.items.find((one) => one.waitsForYou && one.kind === "question");
      const first = waits && {
        ...(await readQuestion({
          ...input,
          question: waits.question,
          you,
          withDrafts: true,
        })),
        ...forYou,
      };
      return send({ ...list, ...(first ? { first } : {}), ...forYou });
    }
    if (page && url.pathname === "/api/questions/one") {
      const detail = await readOne({
        ...input,
        ...page,
        you,
        withDrafts: true,
      });
      return send({ ...detail, ...forYou });
    }
    if (page && url.pathname === "/api/questions/why") {
      const told = await whyOf({ ...input, about: page.about, noSync: true });
      return send({ ...told, ...forYou });
    }
    if (req.method !== "POST") return false;
    if (url.pathname === "/api/questions/answer") {
      const { by, ...answer } = await sent(req, answerSchema);
      const result: AnswerResult = {
        saved: await answerQuestion({
          ...changing,
          ...answer,
          by: whoDoes(by),
        }),
      };
      return send(result);
    }
    if (url.pathname === "/api/questions/ask") {
      const { by, ask } = await sent(req, questionSchema);
      const result: AskResult = {
        saved: await askQuestion({ ...changing, ask, by: whoDoes(by) }),
      };
      return send(result);
    }
    if (url.pathname === "/api/questions/say") {
      const { by, ...said } = await sent(req, saySchema);
      const result: SayResult = {
        saved: await sayFeedback({ ...input, ...said, by: whoDoes(by) }),
      };
      return send(result);
    }
    if (url.pathname === "/api/questions/withdraw") {
      const { by, question } = await sent(req, withdrawSchema);
      const result: WithdrawResult = {
        saved: await withdrawQuestion({
          ...changing,
          question,
          by: whoDoes(by),
        }),
      };
      return send(result);
    }
    if (url.pathname === "/api/questions/take-back") {
      const { by, seen, ...taken } = await sent(req, takeBackSchema);
      const { question } = taken;
      if (await namesFeedback({ ...input, question })) {
        const result: TakeBackFeedbackResult = {
          saved: await takeBackFeedback({
            ...input,
            question,
            by: whoDoes(by),
          }),
        };
        return send(result);
      }
      if (seen === undefined)
        throw new StudioError(400, "This cannot be done to a question.");
      const result: TakeBackResult = {
        saved: await takeBackAnswer({
          ...changing,
          ...taken,
          seen,
          by: whoDoes(by),
        }),
      };
      return send(result);
    }
    if (url.pathname === "/api/questions/write") {
      const { by, ...message } = await sent(req, messageSchema);
      const result: WriteResult = {
        saved: await writeUnder({ ...input, ...message, by: whoDoes(by) }),
      };
      return send(result);
    }
    if (url.pathname === "/api/questions/draft") {
      const { by, ...draft } = await sent(req, draftSchema);
      const result: DraftResult = {
        saved: await draftOf({ ...input, ...draft, by: whoDoes(by) }),
      };
      return send(result);
    }
    if (url.pathname === "/api/questions/discard") {
      const { by, ...gone } = await sent(req, discardSchema);
      const result: DiscardResult = {
        saved: await discardDrafts({ ...input, ...gone, by: whoDoes(by) }),
      };
      return send(result);
    }
    if (url.pathname === "/api/questions/share") {
      const { by, ...shared } = await sent(req, shareSchema);
      const result: ShareResult = {
        saved: await shareDraft({ ...changing, ...shared, by: whoDoes(by) }),
      };
      return send(result);
    }
  } catch (error) {
    if (error instanceof PlanVersionError) {
      const { message } = error;
      // A note that is gone meanwhile: read again, the others can be shared.
      const code =
        error.code === "item-not-found" &&
        url.pathname === "/api/questions/share"
          ? "conflict"
          : // A place that is not there: what was to be said about it is not.
            error.code === "item-not-found" &&
              url.pathname === "/api/questions/say"
            ? "invalid-input"
            : error.code;
      if (
        req.method === "POST" &&
        (code === "answer-is-built" ||
          code === "conflict" ||
          code === "invalid-input")
      ) {
        const result: AnswerResult = { refused: code, message };
        return send(result);
      }
    }
    throw planVersionStudioError(error);
  }
  return false;
}
