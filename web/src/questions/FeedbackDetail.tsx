// SPDX-License-Identifier: MIT
// Something that was said of the project: what it is about, what became of it,
// what was said to it since, and one's own word to it.
import { useEffect, useEffectEvent, useId, useRef, useState } from "react";
import type { FeedbackChanged } from "../../../src/architecture/feedback-change";
import type { FeedbackPage } from "../../../src/studio/questions-protocol";
import { writeAddress } from "../address";
import { shownRecordId } from "../display";
import { moment } from "../home/moment";
import { sentPhotos, usePhotos } from "../photos/chosen-photos";
import { PhotoField } from "../photos/PhotoField";
import { WhoReads } from "./WhoReads";
import { PhotoDeedsOf } from "../photos/PhotoDeeds";
import { PhotosShown } from "../photos/PhotosShown";
import { Button } from "../ui/Button";
import { withMod } from "../ui/keys";
import { shownItemState } from "../ui/state";
import { StateMark } from "../ui/StateMark";
import {
  answerDrafts,
  dropAnswerDraft,
  keepAnswerDraft,
  useAnswerDraft,
  type Draft,
} from "./answer-drafts";
import { useStaysInSight } from "./in-sight";
import { QuestionSign } from "./QuestionSign";
import { QuestionTurns } from "./QuestionTurns";
import { forWhom, placeWords, resolvedWords } from "./question-words";
import { SaveTrouble } from "./SaveTrouble";
import { useQuestionSave } from "./useQuestionSave";
import { WhoAreYou } from "./WhoAreYou";
import { useYourName } from "./your-name";

type Does = "asks-back" | "resolves" | "opens";

export function FeedbackDetail({
  detail,
  isChosen,
  onChanged,
  onEarlier,
  onOpenRecord,
  onGone,
}: {
  detail: FeedbackPage;
  /** Somebody came for it: where they have to read on is in sight. */
  isChosen: boolean;
  onChanged: () => void;
  onEarlier: () => void;
  onOpenRecord: (record: string) => void;
  /** It was taken back. */
  onGone: () => void;
}) {
  const { question, title, talk, by: from, resolved, waitsFor } = detail,
    { became } = detail;
  const titleId = useId(),
    fieldId = useId();
  const page = useRef<HTMLElement>(null),
    heading = useRef<HTMLHeadingElement>(null);
  const name = useYourName(),
    you = detail.readAs;
  const isAsked = !detail.you && (!name || you !== name);
  const by = detail.you || !you ? {} : { by: you };
  const draft = useAnswerDraft(question),
    words = draft?.words ?? "",
    own = words.trim(),
    photos = usePhotos<Draft>(answerDrafts, question, () => ({
      as: "remark",
      seen: talk.total,
      words: "",
    })),
    /** A photo says something without words, too. */
    isBegun = !!own || photos.photos.length > 0;
  const [said, setSaid] = useState<{ words: string; total: number }>();
  const field = useRef<HTMLTextAreaElement>(null),
    staysInSight = useStaysInSight(
      field,
      `${words}${photos.photos.length || ""}`,
    );
  const isClaim = !!resolved?.isClaim,
    isResolved = !!resolved && !isClaim;
  const { isSaving, trouble, send } = useQuestionSave(
    { turnsTotal: talk.total, readAs: you },
    draft,
    onChanged,
  );
  // In a long talk one comes for what was said last, if it waits for one.
  const start = useEffectEvent(() => {
    if (!isChosen) return;
    heading.current?.scrollIntoView({ block: "nearest" });
    const last = page.current?.querySelector(".question-turns li:last-child");
    if (
      detail.waitsForYou &&
      last &&
      last.getBoundingClientRect().bottom > innerHeight * 0.8
    )
      last.scrollIntoView({ block: "center" });
  });
  useEffect(() => start(), []);
  const write = (done: string, does?: Does) =>
    void send<FeedbackChanged>(
      "write",
      {
        question,
        ...(own ? { words: own } : {}),
        ...(does ? { does } : {}),
        ...sentPhotos(photos.photos),
        ...by,
      },
      () => {
        dropAnswerDraft(question, draft);
        setSaid({ words: done, total: talk.total + 1 });
        heading.current?.focus();
        onChanged();
      },
    );
  // One agrees to what is there: what came of it can still be to do.
  const cameOf = became?.state
    ? shownItemState(became.state, became.kind ?? "")
    : undefined;
  const unbuilt =
    became && cameOf && cameOf.tone !== "good"
      ? `${shownRecordId(became.record)} is ${cameOf.word === "to build" ? "still to build" : `${cameOf.word}, and not done`}.`
      : "";
  const saving = isSaving ? "Saving…" : photos.reason,
    needsWords = saving ?? (isBegun ? undefined : "Write something first");
  const isYours = from.name === you;
  // A first line that is longer than a title is read whole.
  const all = detail.words.trim();
  const rest = all.startsWith(`${title}\n`)
    ? all.slice(title.length).trim()
    : all === title
      ? ""
      : all;
  return (
    <PhotoDeedsOf value={isAsked ? null : { by, onChanged }}>
      <article ref={page} className="question-page" aria-labelledby={titleId}>
        <header>
          <p className="question-meta">
            <QuestionSign
              isFeedback
              look={
                detail.waitsForYou
                  ? "yours"
                  : isResolved
                    ? "answered"
                    : "others"
              }
            />
            {isYours ? "You" : from.name} said it ·{" "}
            <time dateTime={detail.at}>{moment(detail.at)}</time>
            {isResolved && ` · ${resolvedWords(resolved, you)}`}
            {detail.waitsForYou ? (
              <strong> · waits for you{isClaim && ": is it resolved?"}</strong>
            ) : (
              waitsFor && ` · waits for ${forWhom(waitsFor)}`
            )}
          </p>
          <h2 id={titleId} ref={heading} tabIndex={-1}>
            {title}
          </h2>
          {rest && <p className="question-text">{rest}</p>}
          <PhotosShown
            photos={detail.photos}
            of={{
              question,
              by: isYours ? "you" : from.name,
              at: detail.at,
              words: detail.words,
            }}
          />
        </header>
        {detail.about.map((about, i) => (
          <Place key={i} about={about} />
        ))}
        <QuestionTurns
          question={question}
          detail={{ turns: [], turnsTotal: 0, nextOffset: null, talk }}
          onEarlier={onEarlier}
          you={you}
        />
        {became && (
          <section>
            <h3>What became of it</h3>
            <ul className="question-records">
              <li>
                <button
                  type="button"
                  onClick={() => onOpenRecord(became.record)}
                >
                  <code>{shownRecordId(became.record)}</code>
                  <span>{became.title ?? "not in the plan here"}</span>
                  {cameOf && <StateMark state={cameOf} />}
                </button>
              </li>
            </ul>
          </section>
        )}
        <div className="question-said">
          <p role="status">{said && talk.total <= said.total && said.words}</p>
        </div>
        {isAsked ? (
          <WhoAreYou before={name} onNamed={() => {}} />
        ) : (
          <div className="answer-field">
            {isClaim && (
              <div className="question-actions">
                <span>
                  {unbuilt || "It counts as resolved once a person agrees."}
                </span>
                <Button
                  look={isBegun || unbuilt ? "secondary" : "primary"}
                  reason={saving}
                  onClick={() => write("Resolved.", "resolves")}
                >
                  Yes, resolved
                </Button>
              </div>
            )}
            <label className="sr-only" htmlFor={fieldId}>
              Your word to it
            </label>
            <PhotoField photos={photos} isSaving={isSaving}>
              <textarea
                ref={field}
                id={fieldId}
                className="text-input"
                onFocus={staysInSight}
                rows={2}
                maxLength={4000}
                placeholder={
                  isClaim
                    ? "What is still wrong?"
                    : isResolved
                      ? "Is it back? What do you see?"
                      : "Write to it…"
                }
                value={words}
                readOnly={isSaving}
                onChange={(event) =>
                  keepAnswerDraft(question, {
                    ...draft,
                    as: "remark",
                    seen: talk.total,
                    words: event.target.value,
                  })
                }
                onKeyDown={(event) => {
                  if (
                    event.key !== "Enter" ||
                    !(event.ctrlKey || event.metaKey)
                  )
                    return;
                  event.preventDefault();
                  if (!needsWords)
                    write(
                      isResolved ? "Open again." : "Sent.",
                      isResolved ? "opens" : undefined,
                    );
                }}
              />
            </PhotoField>
            <SaveTrouble trouble={trouble} />
            <div className="answer-actions">
              <span>
                <WhoReads photos={photos.photos.length} />
              </span>
              {isResolved ? (
                <Button
                  look={isBegun ? "primary" : "secondary"}
                  reason={saving}
                  onClick={() => write("Open again.", "opens")}
                >
                  It is back
                </Button>
              ) : (
                <>
                  {!isClaim && (
                    <Button
                      reason={saving}
                      onClick={() => write("Resolved.", "resolves")}
                    >
                      It is resolved
                    </Button>
                  )}
                  {detail.waitsForYou && !isClaim && (
                    <Button
                      reason={needsWords}
                      onClick={() => write("Asked back.", "asks-back")}
                    >
                      Ask back
                    </Button>
                  )}
                  <Button
                    look={isBegun ? "primary" : "secondary"}
                    reason={needsWords}
                    title={withMod("Enter")}
                    onClick={() => write("Sent.")}
                  >
                    {isClaim ? "Not yet" : "Reply"}
                  </Button>
                </>
              )}
            </div>
          </div>
        )}
        <p className="question-meta">
          Called <code>{question}</code> on the command line and by agents.
          {detail.canTakeBack && (
            <>
              {" "}
              <button
                type="button"
                className="text-link"
                disabled={isSaving}
                onClick={() =>
                  void send("take-back", { question, ...by }, () => onGone())
                }
              >
                Take it back
              </button>
            </>
          )}
        </p>
      </article>
    </PhotoDeedsOf>
  );
}

function Place({ about }: { about: FeedbackPage["about"][number] }) {
  const words = placeWords(about);
  if ("isUnknown" in about)
    return <p className="question-meta">About {words}</p>;
  if (about.of === "record" && "id" in about)
    return (
      <p className="question-meta">
        About{" "}
        <a
          className="text-link"
          href={writeAddress({ view: "plan", record: `plan:${about.id}` })}
        >
          {shownRecordId(about.id)} {"title" in about ? about.title : ""}
        </a>
      </p>
    );
  if (!("path" in about)) return null;
  const { path, line, text, nowAt } = about;
  const address = path.endsWith(".pym")
    ? writeAddress({ view: "designs", file: path })
    : writeAddress({ view: "code", graph: "file", file: path });
  return (
    <figure className="said-of">
      <figcaption>
        {about.isGone ? (
          `${path} is not there any more`
        ) : (
          <a className="text-link" href={address}>
            {words}
          </a>
        )}
        {nowAt &&
          !about.isGone &&
          ` · ${nowAt.length ? `these words are on ${nowAt.length} lines now` : "that line is not there any more"}`}
      </figcaption>
      {text && (
        <code>
          {about.lines?.find((one) => one.line === line)?.text ?? text}
        </code>
      )}
    </figure>
  );
}
