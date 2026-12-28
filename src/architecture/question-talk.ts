// SPDX-License-Identifier: MIT
/** What is said under a question beside its answers: remarks, asking back,
 * and that the talk is resolved. It decides nothing; it only says whose turn
 * it is (`afterTalk`). Kept by question-talk-files.ts. */
import { z } from "zod";
import {
  isFor,
  sameWho,
  sidesOf,
  whoSchema,
  wordsSchema,
  type Answer,
  type Asked,
  type Who,
} from "./question.js";

/** `asks-back` waits for the other side, `opens` takes a resolution back. */
export type Does = "asks-back" | "resolves" | "opens";
/** A photo, as a message names it. The file lies beside it, or does not
 * (photo-files.ts). */
const photoSchema = z.looseObject({
  file: z.string().max(60),
  width: z.number(),
  height: z.number(),
  bytes: z.number(),
});
export type PhotoNote = z.infer<typeof photoSchema>;
export const messageSchema = z.looseObject({
  by: whoSchema,
  at: z.string().max(40),
  words: wordsSchema.optional(),
  /** What it does beside saying something. One a later release knows is
   * read as a remark. */
  does: z.string().max(40).optional(),
  /** The record that came of it. */
  became: z.string().max(120).optional(),
  photos: z.array(photoSchema).max(20).optional(),
  /** It is a part of an answer, by its ID, or of the "question" itself, and
   * shows their photos: no turn of the talk, also once the answer is taken
   * back. It is only shown (`talkSince`). */
  partOf: z.string().max(300).optional(),
});
export type Message = z.infer<typeof messageSchema>;

export interface TalkStands {
  /** For whom the question waits, with what was said since its last answer. */
  waitsFor: string | null;
  /** Who waits for them, where something said here made it their turn. */
  speaker?: Who;
  /** Who said that it is resolved. An agent's word is a claim: it waits for a
   * person to agree. */
  resolved?: { by: Who; at: string; isClaim: boolean };
}

/** Whose turn it is after `messages`, said since the last answer, the oldest
 * first; `waitsFor` is whose it was before them. */
export function afterTalk(
  asked: Asked,
  answers: readonly Answer[],
  /** Who may change what a person decided, while it stands. */
  decider: string | undefined,
  waitsFor: string | null,
  messages: readonly Message[],
): TalkStands {
  const { otherSide } = sidesOf(asked, answers);
  let now: TalkStands = { waitsFor };
  for (const { by, at, does } of messages) {
    // What a person has resolved, an agent opens only by saying so: neither a
    // remark of its own nor its word that it is resolved changes that.
    if (
      now.resolved?.isClaim === false &&
      by.is === "agent" &&
      does !== "asks-back" &&
      does !== "opens"
    )
      continue;
    if (does === "resolves") {
      const isClaim = by.is === "agent";
      // It is since the first who said so.
      if (now.resolved?.isClaim === false) continue;
      now = {
        waitsFor: isClaim ? "person" : waitsFor,
        ...(isClaim ? { speaker: by } : {}),
        resolved: { by, at, isClaim },
      };
    } else if (does === "asks-back" || does === "opens") {
      now = { waitsFor: otherSide(by, decider), speaker: by };
    } else if (now.resolved)
      // Writing back opens it again; against a claim, it says that it is not.
      now =
        now.resolved.isClaim && by.is === "person"
          ? { waitsFor: otherSide(by, decider), speaker: by }
          : { waitsFor };
    else if (
      // Only whom it asks replies to it: another person's remark, written
      // elsewhere in the meantime, leaves it waiting.
      now.speaker &&
      now.waitsFor !== null &&
      isFor(now.waitsFor, by) &&
      !sameWho(by, now.speaker)
    ) {
      now = { waitsFor };
    }
  }
  return now;
}
