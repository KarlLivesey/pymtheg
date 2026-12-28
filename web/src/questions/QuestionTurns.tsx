// SPDX-License-Identifier: MIT
// What was said to a question, answers and talk in order of time, the oldest
// first. The choices that count stand by the field; here an offer has its
// words, and one that was replaced names what it offered.
import type { QuestionPage } from "../../../src/studio/questions-protocol";
import { moment } from "../home/moment";
import { PhotosShown } from "../photos/PhotosShown";

/** All that a thread is drawn from: feedback has no answers in it. */
type Thread = Pick<
  QuestionPage,
  "turns" | "turnsTotal" | "nextOffset" | "talk"
> &
  Partial<Pick<QuestionPage, "asked" | "offer">>;
type Turn = QuestionPage["turns"][number];
type Message = QuestionPage["talk"]["messages"][number];

/** What is there of both, without what is older than a gap in either. */
function inOrder({ turns, nextOffset, talk }: Thread) {
  const from = [
    nextOffset === null ? "" : (turns.at(-1)?.at ?? ""),
    talk.nextOffset === null ? "" : (talk.messages.at(-1)?.at ?? ""),
  ].reduce((a, b) => (a > b ? a : b));
  return [
    ...turns.map((turn) => ({ at: turn.at, turn, message: undefined })),
    ...talk.messages.map((message) => ({
      at: message.at,
      turn: undefined,
      message,
    })),
  ]
    .filter(({ at }) => at >= from)
    .toSorted((a, b) => (a.at < b.at ? -1 : a.at > b.at ? 1 : 0));
}

const did: Record<string, string> = {
  "asks-back": "asked back",
  resolves: "says it is resolved",
  opens: "opened it again",
};

export function QuestionTurns({
  question,
  detail,
  onEarlier,
  you,
}: {
  question: string;
  detail: Thread;
  onEarlier: () => void;
  you?: string | null;
}) {
  const { turns, turnsTotal, talk } = detail;
  const said = inOrder(detail),
    earlier = turnsTotal + talk.total - talk.unreadable - said.length;
  const takenBack = new Set(turns.map(({ takesBack }) => takesBack));
  return (
    <section className="question-turns" aria-label="What was said">
      {earlier > 0 && (
        <button type="button" className="text-link" onClick={onEarlier}>
          {earlier} earlier
        </button>
      )}
      <ol>
        {said.map(({ at, turn, message }) => {
          const { by } = turn ?? message;
          const does = turn
            ? turn.takesBack
              ? "took the answer back"
              : takenBack.has(turn.turn) && "taken back"
            : message.does === "resolves" && by.is === "person"
              ? "resolved it"
              : did[message.does ?? ""];
          return (
            <li
              key={turn ? turn.turn : at + by.name}
              className={by.is}
              data-taken-back={(turn && takenBack.has(turn.turn)) || undefined}
            >
              <p className="question-meta">
                <strong>{by.name === you ? "You" : by.name}</strong>
                {by.passedOnBy && ` (told ${by.passedOnBy})`}
                {does &&
                  ` ${turn && !turn.takesBack ? "· " : ""}${does}`} ·{" "}
                <time dateTime={at}>{moment(at)}</time>
              </p>
              {turn ? (
                <Answered turn={turn} detail={detail} />
              ) : (
                <>
                  <Words of={message} />
                  <PhotosShown
                    photos={message.photos}
                    of={{
                      question,
                      by: by.name === you ? "you" : by.name,
                      at,
                      words: message.words ?? "",
                    }}
                  />
                  {message.became && (
                    <p className="question-meta">It became {message.became}.</p>
                  )}
                </>
              )}
            </li>
          );
        })}
      </ol>
      {talk.unreadable > 0 && (
        <p className="question-meta">
          {talk.unreadable} more could not be read in the design folder.
        </p>
      )}
    </section>
  );
}

const Words = ({ of }: { of: Turn | Message }) =>
  of.words ? <p className="question-text">{of.words}</p> : null;

function Answered({ turn, detail }: { turn: Turn; detail: Thread }) {
  const { turns, asked, offer } = detail;
  const choices = [asked, ...turns].flatMap((one) => one?.choices ?? []);
  const first = turn.choices?.[0]?.id;
  return (
    <>
      {turn.choice !== undefined && (
        <p>
          chose{" "}
          <strong>
            {choices.find(({ id }) => id === turn.choice)?.title ?? turn.choice}
          </strong>
        </p>
      )}
      {turn.agrees !== undefined && <p>agreed</p>}
      <Words of={turn} />
      {turn.choices && offer?.choices[0]?.id !== first && (
        <p className="question-meta">
          offered {turn.choices.map(({ title }) => title).join(" · ")}
        </p>
      )}
    </>
  );
}
