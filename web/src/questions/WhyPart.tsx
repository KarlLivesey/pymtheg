// SPDX-License-Identifier: MIT
// Why something is as it is, the same wherever it stands: what was decided, to
// what, by whom and in whose words; the rest is one press away. Where nothing
// says why, that is said, and one can ask it right there.
import { useRef, useState } from "react";
import type {
  Reason,
  Undecided,
} from "../../../src/architecture/questions-why";
import type { WhyPage } from "../../../src/studio/questions-protocol";
import { writeAddress } from "../address";
import { dayName } from "../home/moment";
import { NotRead } from "../home/NotRead";
import { useRead, type Read } from "../home/useRead";
import { shownItemState } from "../ui/state";
import type { AskedAbout } from "./asked-about";
import { toAdd } from "../plan/to-add";
import { AskWhy, useIsWhyBegun, type Asked } from "./AskWhy";
import { answerVerb, forWhom } from "./question-words";
import { QuestionSign } from "./QuestionSign";
import { asYou, useYourName } from "./your-name";
import "./why.css";

/** `about` is a record or a symbol by its ID; null while it is not to be read. */
export function useWhy(about: string | null, round: number | string) {
  const name = useYourName();
  return useRead<WhyPage>(
    about && `questions/why?about=${encodeURIComponent(about)}${asYou(name)}`,
    round,
    about,
  );
}

export function WhyPart({
  read: { value, error },
  toldAbove,
  title,
  about,
  on,
  heading = "Why",
  onAsk,
  askedFor,
  onAgain,
}: {
  read: Read<WhyPage>;
  /** The question that stands above it already, in what there is to do. */
  toldAbove?: string | undefined;
  /** What it is asked of, as one calls it. */
  title: string;
  /** What a question from here is about, where it can be said. */
  about: AskedAbout | null;
  /** The record on whose own page it stands. */
  on?: string;
  /** Shown only once something says why, or it was asked for: each new number
   * opens the question. */
  askedFor?: number;
  /** Null where what stands above it says it already. */
  heading?: string | null;
  /** Asks the same of one of the several it fits. */
  onAsk?: (fit: { id: string; title: string }) => void;
  onAgain: () => void;
}) {
  const label = heading ?? `Why ${title}`;
  // What one is writing stays, whatever is read meanwhile, until it is sent
  // or given up.
  const [asking, setAsking] = useState<"no" | "writes" | Asked>("no");
  const [opened, setOpened] = useState(0);
  if (askedFor && askedFor !== opened) {
    setOpened(askedFor);
    if (asking === "no") setAsking("writes");
  }
  const isSaid =
    !!value &&
    (value.reasons.length + value.undecided.length > 0 || !!value.fits);
  // What was asked stands here, whether or not what one looks at finds it.
  const asked = typeof asking === "object" ? asking : null;
  const isFound = value?.undecided.some(({ id }) => id === asked?.question);
  const undecided = value?.undecided.filter(({ id }) => id !== toldAbove);
  const section = useRef<HTMLElement>(null);
  const isBegun = useIsWhyBegun(about, title);
  const isQuiet = askedFor !== undefined && !error && isEmpty(value, on);
  const isNothingToTell = isQuiet && asking === "no" && !isBegun;
  // On a record's own page what it says itself stands above already.
  if (
    asking === "no" &&
    value?.reasons.length === 1 &&
    isOwn(value.reasons[0]!, on) &&
    !undecided?.length
  )
    return null;
  if (isNothingToTell) return null;
  return (
    <section ref={section} className="why" aria-label={label} tabIndex={-1}>
      {heading && <h3>{heading}</h3>}
      {value?.fits ? (
        <Several page={value} fits={value.fits} onAsk={onAsk} />
      ) : value ? (
        <Told
          page={{ ...value, undecided: undecided ?? [] }}
          own={on}
          isSaid={isSaid}
        />
      ) : (
        <NotRead error={error} rows={1} onRetry={onAgain} />
      )}
      {asked && !isFound && <JustAsked asked={asked} />}
      {(asking === "writes" || (value && !asked)) && (
        <AskWhy
          title={title}
          about={about}
          you={value ? value.you : null}
          isOpen={asking === "writes"}
          isSaid={isSaid}
          onOpen={(isOpen) => {
            setAsking(isOpen ? "writes" : "no");
            if (isOpen || !isQuiet) return;
            const record = section.current?.closest(".architecture-detail");
            requestAnimationFrame(() => {
              if (!section.current) toAdd(record);
            });
          }}
          symbol={
            value?.place?.line === undefined
              ? value?.place?.symbolId
              : undefined
          }
          onAsked={(now) => {
            setAsking(now);
            onAgain();
          }}
          onTakenBack={() => {
            setAsking("no");
            onAgain();
          }}
        />
      )}
    </section>
  );
}
/** Nothing says why, nor anything near it. */
const isEmpty = (page: WhyPage | undefined | null, own: string | undefined) =>
  !page ||
  (!page.fits &&
    !page.notes.length &&
    ![...page.reasons, ...page.undecided].length &&
    page.fallen.every(({ id }) => id === own) &&
    page.nearest.every(({ record }) => record === own));
/** What the record says itself, without a question. */
const isOwn = ({ question, decision }: Reason, own: string | undefined) =>
  !question && decision === own;

function Several({
  page: { is, fitsTotal = 0 },
  fits,
  onAsk,
}: {
  page: WhyPage;
  fits: NonNullable<WhyPage["fits"]>;
  onAsk: ((fit: { id: string; title: string }) => void) | undefined;
}) {
  return (
    <>
      <p>
        {is === "code"
          ? `${fitsTotal} places in the code are called that. Which one?`
          : `${fitsTotal} questions and decisions have these words. Which one?`}
      </p>
      <ul>
        {fits.map((fit) => (
          <li key={fit.id}>
            <button
              type="button"
              className="text-link"
              onClick={() => onAsk?.(fit)}
            >
              {fit.title}
            </button>
          </li>
        ))}
      </ul>
      {fitsTotal > fits.length && (
        <p className="why-quiet">
          and {fitsTotal - fits.length} more: say it more exactly
        </p>
      )}
    </>
  );
}

function Told({
  page,
  own,
  isSaid,
}: {
  page: WhyPage;
  own: string | undefined;
  isSaid: boolean;
}) {
  const { undecided, notes, readAs } = page;
  const reasons = page.reasons.filter((reason) => !isOwn(reason, own)),
    fallen = page.fallen.filter(({ id }) => id !== own),
    nearest = page.nearest.filter(({ record }) => record !== own);
  const more = page.reasonsTotal - page.reasons.length;
  return (
    <>
      {reasons.map((reason) => (
        <Said
          key={reason.question ?? reason.decision}
          reason={reason}
          you={readAs}
          isOfRecord={own !== undefined}
        />
      ))}
      {more > 0 && <p className="why-quiet">and {more} more</p>}
      {undecided.map((one) => (
        <Open key={one.id} question={one} />
      ))}
      {!isSaid && (
        <p>
          {nearest.length ? (
            `No decision is written down. ${nearest.length > 1 ? "Its records say" : "Its record says"}:`
          ) : (
            <strong>Nothing says why.</strong>
          )}
        </p>
      )}
      {notes.map((note) => (
        <p key={note} className="why-quiet">
          {note}
        </p>
      ))}
      {nearest.map(({ record, title: name, note }) => (
        <p key={record}>
          <ToRecord id={record}>{name}</ToRecord>{" "}
          <span className="why-quiet">{note}</span>
        </p>
      ))}
      {fallen.length > 0 && (
        <div>
          <p className="why-title">Said of it, and not decided</p>
          <ul>
            {fallen.map(({ id, kind, title: name, state, note }) => (
              <li key={id}>
                <ToRecord id={id}>{name}</ToRecord>{" "}
                <span className="why-quiet">
                  {[shownItemState(state, kind).word, note]
                    .filter(Boolean)
                    .join(" · ")}
                </span>
              </li>
            ))}
          </ul>
        </div>
      )}
    </>
  );
}

const day = (at: string | undefined) => at && dayName(new Date(at), new Date());
const ToRecord = ({ id, children }: { id: string; children: string }) => (
  <a
    className="text-link"
    href={writeAddress({ view: "plan", record: `plan:${id}` })}
  >
    {children}
  </a>
);
const ToQuestion = ({ id, children }: { id: string; children: string }) => (
  <a
    className="text-link"
    href={writeAddress({ view: "plan", show: "questions", question: id })}
  >
    {children}
  </a>
);

function Said({
  reason,
  you,
  isOfRecord,
}: {
  reason: Reason;
  you: string | null;
  /** On the page of a record: what an agent answered does not decide that. */
  isOfRecord: boolean;
}) {
  const { because, means, said, text, by, at, question, decision, way } =
    reason;
  const { notTaken, before, since, pick, overruled } = reason;
  const name = (who: string | undefined) =>
    who === undefined ? "Somebody" : who === you ? "You" : who;
  // One's own words need no name beside the name above them.
  const isOne = said.length === 1 && said[0]!.by === by?.name;
  const isMore = notTaken.length + before.length + since.length > 0;
  return (
    <div className="why-said">
      <QuestionSign look="answered" />
      <strong>{because}</strong>
      {question ? (
        <p className="why-quiet">
          to:{" "}
          <ToQuestion id={question}>
            {reason.questionTitle ?? question}
          </ToQuestion>
        </p>
      ) : (
        decision && (
          <p className="why-quiet">
            <ToRecord id={decision}>{decision}</ToRecord>
          </p>
        )
      )}
      <p className="why-quiet">
        {[
          by
            ? `${name(by.name)} ${isOfRecord && by.is === "agent" ? "answered" : answerVerb(reason)}`
            : "As the plan says",
          reason.agreedWith && `agreed with ${reason.agreedWith}`,
          day(at),
          ...way,
          reason.askedIn && `asked in ${reason.askedIn}`,
          reason.notInPlanYet && "not in the plan here yet",
        ]
          .filter(Boolean)
          .join(" · ")}
      </p>
      {reason.caution && <p className="why-careful">{reason.caution}</p>}
      {reason.askedAgainIn && (
        <p className="why-careful">
          It is asked again in {reason.askedAgainIn}, and not decided there yet.
        </p>
      )}
      {reason.offeredSince && question && (
        <p className="why-careful">
          Other choices were offered since, and none is taken yet:{" "}
          <ToQuestion id={question}>look at them</ToQuestion>
        </p>
      )}
      {overruled && (
        <p className="why-careful">
          The plan was changed after an answer: {name(overruled.by)} had said “
          {overruled.title}”.
        </p>
      )}
      {means && (
        <p>
          <span className="why-quiet">That means:</span> {means}
        </p>
      )}
      {pick && reason.tookPick && (
        <p>
          <span className="why-quiet">{name(pick.by)} recommended it</span>
          {pick.why && `: ${pick.why}`}
        </p>
      )}
      {said.map(({ by: who, words }, i) => (
        <blockquote key={i}>
          {!isOne && <span className="why-quiet">{name(who)}: </span>}
          {words}
        </blockquote>
      ))}
      {text && <p className="why-words">{text}</p>}
      {isMore && (
        <details>
          <summary>What else was offered, and what stood before</summary>
          <More title="Not taken">
            {notTaken.map(({ title, means: meant, isPick }) => ({
              text: title,
              quiet: [
                meant,
                isPick &&
                  pick &&
                  `${name(pick.by)} would have taken this${pick.why ? `: ${pick.why}` : ""}.`,
              ],
            }))}
          </More>
          <More title="Before that">
            {before.map(({ title, by: who, at: then }) => ({
              text: title,
              quiet: [[name(who), day(then)].filter(Boolean).join(" · ")],
            }))}
          </More>
          <More title="Said since">
            {since.map(({ words, by: who, at: then }) => ({
              text: words,
              quiet: [`${name(who)} · ${day(then)}`],
            }))}
          </More>
        </details>
      )}
    </div>
  );
}
const More = ({
  title,
  children,
}: {
  title: string;
  children: { text: string; quiet: (string | false | undefined)[] }[];
}) =>
  children.length > 0 && (
    <div>
      <p className="why-title">{title}</p>
      <ul>
        {children.map(({ text, quiet }, i) => (
          <li key={i}>
            {text}{" "}
            <span className="why-quiet">{quiet.filter(Boolean).join(" ")}</span>
          </li>
        ))}
      </ul>
    </div>
  );

const JustAsked = ({ asked: { question, title } }: { asked: Asked }) => (
  <div className="why-said">
    <QuestionSign look="others" />
    <strong>Asked</strong>
    <p>
      <ToQuestion id={question}>{title}</ToQuestion>
    </p>
  </div>
);
const Open = ({
  question: { id, title, waitsFor, askedIn, way },
}: {
  question: Undecided;
}) => (
  <div className="why-said">
    <QuestionSign look="others" />
    <strong>Not decided yet</strong>
    <p>
      <ToQuestion id={id}>{title}</ToQuestion>
    </p>
    <p className="why-quiet">
      {[
        waitsFor && `waits for ${forWhom(waitsFor)}`,
        askedIn && `asked in ${askedIn}`,
        ...way,
      ]
        .filter(Boolean)
        .join(" · ")}
    </p>
  </div>
);
