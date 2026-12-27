// SPDX-License-Identifier: MIT
// Why something is as it is, the same wherever it stands: what was decided, to
// what, by whom and in whose words; the rest is one press away. Where nothing
// says why, that is said, and one can ask it right there.
import { useState } from "react";
import type {
  Reason,
  Undecided,
} from "../../../src/architecture/questions-why";
import type { WhyPage } from "../../../src/studio/questions-protocol";
import { writeAddress } from "../address";
import { dayName } from "../home/moment";
import { NotRead } from "../home/NotRead";
import { useRead, type Read } from "../home/useRead";
import { shownState } from "../ui/state";
import type { AskedAbout } from "./asked-about";
import { AskWhy } from "./AskWhy";
import { forWhom } from "./question-words";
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
  title,
  about,
  isPlain = false,
  onAgain,
}: {
  read: Read<WhyPage>;
  /** What it is asked of, as one calls it. */
  title: string;
  about: AskedAbout;
  /** Below its link, without a heading. */
  isPlain?: boolean;
  onAgain: () => void;
}) {
  const label = isPlain ? `Why ${title}` : "Why";
  // What one is writing stays, whatever is read meanwhile, until it is sent
  // and stands above, or is given up.
  const [asking, setAsking] = useState<"no" | "writes" | "sent">("no");
  const isSaid = !!value && value.reasons.length + value.undecided.length > 0;
  if (asking === "sent" && isSaid) setAsking("no");
  // On a record's own page what it says itself stands above already.
  const own = about.of === "record" && !isPlain ? about.id : undefined;
  if (
    asking === "no" &&
    value?.reasons.length === 1 &&
    isOwn(value.reasons[0]!, own) &&
    !value.undecided.length
  )
    return null;
  return (
    <section className="why" aria-label={label} tabIndex={-1}>
      {!isPlain && <h3>Why</h3>}
      {value ? (
        <Told page={value} own={own} isSaid={isSaid} />
      ) : (
        <NotRead error={error} rows={1} onRetry={onAgain} />
      )}
      {(asking !== "no" || (value && !isSaid)) && (
        <AskWhy
          title={title}
          about={about}
          you={value ? value.you : null}
          isOpen={asking !== "no"}
          onOpen={(isOpen) => setAsking(isOpen ? "writes" : "no")}
          onAsked={() => {
            setAsking("sent");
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
/** What the record says itself, without a question. */
const isOwn = ({ question, decision }: Reason, own: string | undefined) =>
  !question && decision === own;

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
        />
      ))}
      {more > 0 && <p className="why-quiet">and {more} more</p>}
      {undecided.map((one) => (
        <Open key={one.id} question={one} />
      ))}
      {!isSaid && (
        <p>
          <strong>Nothing says why.</strong>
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
          <span className="why-quiet">has a note: {note}</span>
        </p>
      ))}
      {fallen.length > 0 && (
        <div>
          <h4>Said of it, and not decided</h4>
          <ul>
            {fallen.map(({ id, title: name, state, note }) => (
              <li key={id}>
                <ToRecord id={id}>{name}</ToRecord>{" "}
                <span className="why-quiet">
                  {[shownState(state).word, note].filter(Boolean).join(" · ")}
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

function Said({ reason, you }: { reason: Reason; you: string | null }) {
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
          by ? `${name(by.name)} decided` : "As the plan says",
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
      {reason.offeredSinceTo && question && (
        <p className="why-careful">
          Other choices were offered since, and wait for{" "}
          {forWhom(reason.offeredSinceTo)}:{" "}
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
      <h4>{title}</h4>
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
