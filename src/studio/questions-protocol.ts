// SPDX-License-Identifier: MIT
/** The plan's questions as Studio's page gets them. */
import type {
  AnsweredQuestion,
  AskedQuestion,
  WrittenMessage,
  takeBackAnswer,
  withdrawQuestion,
} from "../architecture/questions-change.js";
import type {
  DraftsGone,
  Shared,
  draftOf,
} from "../architecture/questions-drafts.js";
import type {
  FeedbackChanged,
  takeBackFeedback,
} from "../architecture/feedback-change.js";
import type {
  FeedbackDetail,
  FeedbackRow,
} from "../architecture/feedback-read.js";
import type {
  QuestionList,
  QuestionRow,
} from "../architecture/questions-list.js";
import type { PhotoGoes, removePhoto } from "../architecture/photos.js";
import type { PhotosUnder } from "../architecture/photos-under.js";
import type { SaidAbout } from "../architecture/said-about.js";
import type { QuestionDetail } from "../architecture/questions-read.js";
import type { Why } from "../architecture/questions-why.js";

/** Who the page speaks for: Git's name in a trusted project, else none. */
interface ForYou {
  you: string | null;
  /** Under which name it was read, that name or the one they gave: what it
   * says of them holds for this one. */
  readAs: string | null;
}
export type QuestionPage = QuestionDetail & ForYou & Partial<InDesign>;
/** What goes with the design already, for the words before one photo more. */
type InDesign = Pick<FeedbackDetail, "photosInDesign">;
export type FeedbackPage = FeedbackDetail & ForYou;
/** Of questions alone, unless the page asks for feedback too (`feedback=1`). */
export type QuestionsPage<Row = QuestionRow> = Omit<QuestionList, "items"> &
  ForYou & {
    items: Row[];
    /** The first that waits for them, whole, where the page asked for it. */
    first?: QuestionPage;
  };
/** What was said about one record, or in one file. */
export type SaidPage = SaidAbout & ForYou;
export type TalkPage = QuestionsPage<QuestionRow | FeedbackRow>;
/** Why something is as it is. */
export type WhyPage = Why & ForYou;

/** What became of what somebody did to a question. Refused, nothing was saved:
 * something is built on the answer before, somebody else answered meanwhile,
 * or it cannot be done any more. */
export type Outcome<T> =
  | { saved: T }
  | {
      refused: "answer-is-built" | "conflict" | "invalid-input";
      message: string;
    };
export type AnswerResult = Outcome<AnsweredQuestion & PhotosUnder>;
export type DraftResult = Outcome<Awaited<ReturnType<typeof draftOf>>>;
export type DiscardResult = Outcome<DraftsGone>;
export type ShareResult = Outcome<Shared>;
export type AskResult = Outcome<AskedQuestion & PhotosUnder>;
export type WithdrawResult = Outcome<
  Awaited<ReturnType<typeof withdrawQuestion>>
>;
export type PhotoGoesResult = Outcome<PhotoGoes>;
export type PhotoRemovedResult = Outcome<
  Awaited<ReturnType<typeof removePhoto>>
>;
export type SayResult = Outcome<FeedbackChanged>;
export type WriteResult = Outcome<WrittenMessage | FeedbackChanged>;
export type TakeBackFeedbackResult = Outcome<
  Awaited<ReturnType<typeof takeBackFeedback>>
>;
export type TakeBackResult = Outcome<
  Awaited<ReturnType<typeof takeBackAnswer>>
>;
