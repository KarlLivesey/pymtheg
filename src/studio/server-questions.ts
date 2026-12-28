// SPDX-License-Identifier: MIT
/** The plan's questions in Studio: the list, one of them, and what a person
 * does to it: asks, answers, takes that back, or writes something. What
 * a question is and whose turn it is, is architecture/question*.ts. */
import type { ServerResponse } from "node:http";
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
import {
  newPhoto,
  photosInDesign,
  type NewPhoto,
} from "../architecture/photo-files.js";
import { photoType } from "../architecture/photo.js";
import {
  lookAtPhoto,
  removePhoto,
  takePhotoIntoDesign,
} from "../architecture/photos.js";
import { withPhotosUnder } from "../architecture/photos-under.js";
import { readQuestion } from "../architecture/questions-read.js";
import { whyOf } from "../architecture/questions-why.js";
import { saidAbout } from "../architecture/said-about.js";
import { personInStudio } from "../architecture/recent-saves.js";
import { mostPhotos } from "../shared/photo-limits.js";
import { nameInGit } from "../project/git-name.js";
import type {
  AnswerResult,
  AskResult,
  DiscardResult,
  DraftResult,
  PhotoGoesResult,
  PhotoRemovedResult,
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
const takeBackSchema = z
  .object({ ...change, seen: change.seen.optional() })
  .strict();
/** Photos travel with the words they belong to: none is left behind when
 * somebody changes their mind. */
const photosSchema = z
  .array(z.object({ data: z.base64().min(1) }).strict())
  .max(mostPhotos)
  .default([]);
const answerSchema = z
  .object({ ...change, reply: replySchema, photos: photosSchema })
  .strict();
const saySchema = z
  .object({
    by: own.by,
    words: wordsSchema,
    about: z.array(placeSchema).max(50).default([]),
    photos: photosSchema,
  })
  .strict();
const questionSchema = z
  .object({
    ask: askSchema,
    by: own.by,
    photos: photosSchema,
    /** The question's own, made where it is written. */
    key: z.uuid().optional(),
  })
  .strict();
const withdrawSchema = z.object(own).strict();
const messageSchema = z
  .object({
    ...own,
    words: wordsSchema.optional(),
    does: z.enum(["asks-back", "resolves", "opens"]).optional(),
    became: z.string().max(120).optional(),
    photos: photosSchema,
  })
  .strict();
const draftSchema = z.object({ ...own, words: wordsSchema }).strict();
const photoSchema = z
  .object({ ...own, photo: z.string().min(4).max(60) })
  .strict();
/** Without `isSure` it only says what that would do. */
const goesSchema = photoSchema.extend({ isSure: z.boolean().default(false) });
const drafts = z.array(z.string().min(1).max(20)).max(100);
const discardSchema = z.object({ ...own, drafts: drafts.min(1) }).strict();
const shareSchema = z
  .object({
    ...change,
    words: wordsSchema,
    as: z.enum(["answer", "remark", "asks-back"]),
    choice: z.string().max(40).optional(),
    drafts,
    photos: photosSchema,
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
  photo: z.string().max(60).default(""),
  /** The record that feedback is asked for, or the file, or the record whose
   * linked files it is in. */
  record: z.string().max(120).default(""),
  file: z.string().max(2000).default(""),
  links: z.string().max(120).default(""),
  /** With those that are resolved. */
  resolved: z.literal("1").optional(),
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

/** The photos that came with a message, as they are kept. */
const photosOf = (photos: z.infer<typeof photosSchema>) =>
  photos.map(({ data }, index) =>
    newPhoto(Buffer.from(data, "base64"), `Photo ${index + 1}`),
  );
/** A photo's bytes. It is one of three kinds, known by its content, and it can
 * have come by Git from anybody: no page is made of it, whatever is in it. */
function sendPhoto(res: ServerResponse, { bytes, kind }: NewPhoto): true {
  res.setHeader("Content-Type", photoType[kind]);
  res.setHeader("Content-Length", bytes.length);
  res.setHeader("Content-Security-Policy", "default-src 'none'; sandbox");
  res.setHeader("Cross-Origin-Resource-Policy", "same-origin");
  res.end(bytes);
  return true;
}

/** Words with photos: some of a phone's, as base64. */
const withPhotos = {
  maxBytes: 54 * 1024 * 1024,
  tooLarge:
    "These photos are too large together: 40 MB at most with one message. Nothing was sent.",
};
async function sent<T>(
  req: StudioRoute["req"],
  schema: z.ZodType<T>,
  limits?: typeof withPhotos,
) {
  const parsed = schema.safeParse(await body(req, limits));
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
    if (page && url.pathname === "/api/questions/said") {
      const { record, file, links, limit } = page;
      if ([record, file, links].filter(Boolean).length !== 1)
        throw new StudioError(400, "Name a record, a file, or whose links.");
      const said = await saidAbout({
        ...input,
        you,
        of: record ? { record } : file ? { file } : { links },
        limit,
        withResolved: !!page.resolved,
      });
      return send({ ...said, ...forYou });
    }
    if (page && url.pathname === "/api/questions/one") {
      const detail = await readOne({
        ...input,
        ...page,
        you,
        withDrafts: true,
      });
      return send({
        ...detail,
        photosInDesign: photosInDesign(root),
        ...forYou,
      });
    }
    if (page && url.pathname === "/api/questions/photo") {
      const { photo, shown } = await lookAtPhoto({ ...input, ...page });
      if (!shown)
        throw new StudioError(404, `This photo is not here. ${photo.told}`);
      return sendPhoto(res, shown);
    }
    if (page && url.pathname === "/api/questions/why") {
      const told = await whyOf({ ...input, about: page.about, noSync: true });
      return send({ ...told, ...forYou });
    }
    if (req.method !== "POST") return false;
    if (url.pathname === "/api/questions/answer") {
      const { photos, ...answer } = await sent(req, answerSchema, withPhotos);
      const by = whoDoes(answer.by);
      const result: AnswerResult = {
        saved: await withPhotosUnder(
          { ...input, by, photos: photosOf(photos) },
          () => answerQuestion({ ...changing, ...answer, by }),
        ),
      };
      return send(result);
    }
    if (url.pathname === "/api/questions/ask") {
      const { photos, ask, key, ...said } = await sent(
        req,
        questionSchema,
        withPhotos,
      );
      const by = whoDoes(said.by);
      const result: AskResult = {
        saved: await withPhotosUnder(
          {
            ...input,
            by,
            photos: photosOf(photos),
            isOfAsking: true,
          },
          () => askQuestion({ ...changing, ask, key, by }),
        ),
      };
      return send(result);
    }
    if (url.pathname === "/api/questions/say") {
      const { by, photos, ...said } = await sent(req, saySchema, withPhotos);
      const result: SayResult = {
        saved: await sayFeedback({
          ...input,
          ...said,
          photos: photosOf(photos),
          by: whoDoes(by),
        }),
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
      const { by, photos, ...message } = await sent(
        req,
        messageSchema,
        withPhotos,
      );
      const result: WriteResult = {
        saved: await writeUnder({
          ...input,
          ...message,
          photos: photosOf(photos),
          by: whoDoes(by),
        }),
      };
      return send(result);
    }
    if (url.pathname === "/api/questions/photo/with-design") {
      const { by, ...photo } = await sent(req, goesSchema);
      const result: PhotoGoesResult = {
        saved: await takePhotoIntoDesign({
          ...input,
          ...photo,
          by: whoDoes(by),
        }),
      };
      return send(result);
    }
    if (url.pathname === "/api/questions/photo/remove") {
      const { by, ...photo } = await sent(req, photoSchema);
      const result: PhotoRemovedResult = {
        saved: await removePhoto({ ...input, ...photo, by: whoDoes(by) }),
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
      const { by, photos, ...shared } = await sent(
        req,
        shareSchema,
        withPhotos,
      );
      const result: ShareResult = {
        saved: await shareDraft({
          ...changing,
          ...shared,
          photos: photosOf(photos),
          by: whoDoes(by),
        }),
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
