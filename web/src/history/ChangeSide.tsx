// SPDX-License-Identifier: MIT
// Beside the changes, the chosen record: what it was and is, why, the way to
// the plan as it was, and every change of it before.
import { useLayoutEffect, useRef, useState } from "react";
import type {
  RecordChange,
  RecordHistory,
  RecordStep,
} from "../../../src/shared/plan-changes";
import { capital } from "../../../src/shared/project-sentence";
import { writeAddress } from "../address";
import { readUntilAnswered } from "../api";
import { moment } from "../home/moment";
import { NotRead } from "../home/NotRead";
import { useRead } from "../home/useRead";
import { ChangedLines } from "../plan/ChangedLines";
import { useWhy, WhyPart } from "../questions/WhyPart";
import { Button } from "../ui/Button";
import { IconButton } from "../ui/IconButton";
import { Says } from "./ChangeLines";
import { changeSaid, differencesOf, often, savedByWords } from "./change-words";

const pathOf = (ask: Record<string, string | number | undefined>) =>
  `plan-changes/record?${new URLSearchParams(
    Object.entries(ask).flatMap(([name, value]) =>
      value === undefined ? [] : [[name, String(value)]],
    ),
  ).toString()}`;

export function ChangeSide({
  id,
  time,
  since,
  round,
  you,
  onClose,
}: {
  id: string;
  /** As the address has it. */
  time: string;
  /** The time whose changes are listed. */
  since: string | undefined;
  round: number;
  you: string | null;
  onClose: () => void;
}) {
  const [again, setAgain] = useState(0);
  const read = useRead<RecordHistory>(
      pathOf({ id, since }),
      round + again,
      `${id} ${since}`,
    ),
    why = useWhy(`plan:${id}`, round + again),
    found = read.value;
  const back = useRef<HTMLButtonElement>(null);
  // Where it takes the place of the lines, the focus goes with it.
  useLayoutEffect(() => {
    if (back.current?.getClientRects().length) back.current.focus();
  }, [id]);
  const latest = found?.change ?? found?.steps[0],
    title = latest?.title ?? id;
  return (
    <aside
      className="change-side"
      aria-label={title}
      onKeyDown={(event) => {
        if (event.key !== "Escape" || event.defaultPrevented) return;
        event.stopPropagation();
        onClose();
      }}
    >
      <button
        ref={back}
        type="button"
        className="button way-back"
        onClick={onClose}
      >
        ← History
      </button>
      {!found || !latest ? (
        found ? (
          <p>Nothing is kept of this record.</p>
        ) : (
          <NotRead
            error={read.error}
            rows={5}
            onRetry={() => setAgain((n) => n + 1)}
          />
        )
      ) : (
        <>
          <header>
            <h2>{title}</h2>
            <IconButton label="Close" onClick={onClose}>
              <span aria-hidden="true">×</span>
            </IconButton>
          </header>
          <p className="history-quiet">{doneWords(latest)}</p>
          {found.change ? (
            <Different change={found.change} names={found.names} you={you} />
          ) : (
            <p>It did not change in this time.</p>
          )}
          <WhyPart
            read={why}
            title={title}
            about={null}
            on={id}
            askedFor={0}
            onAgain={() => setAgain((n) => n + 1)}
          />
          <p className="change-ways">
            {latest.change !== "gone" && latest.change !== "passed" && (
              <a className="button primary" href={ownPage(latest)}>
                Open the record
              </a>
            )}
            {found.before && (
              <a className="text-link" href={asItWas(id, found.before, time)}>
                See it as it was before
              </a>
            )}
          </p>
          <Steps
            key={`${since} ${round}`}
            id={id}
            time={time}
            first={found}
            you={you}
          />
        </>
      )}
    </aside>
  );
}

const ownPage = ({ id, now }: RecordChange) =>
  writeAddress(
    (now as { kind?: unknown } | undefined)?.kind === "question"
      ? { view: "plan", show: "questions", question: id }
      : { view: "plan", record: `plan:${id}` },
  );
/** The record in the plan as a save left it, and the way back to here. */
const asItWas = (id: string, revision: string, time: string) =>
  writeAddress({
    ...{ view: "plan", record: `plan:${id}`, rev: revision },
    ...{ changed: id, time },
  });

/** "An agent changed it today, 08:18." */
function doneWords({ change, by, at }: RecordChange): string {
  const [did, was] = {
    new: ["wrote it down", "written down"],
    gone: ["took it out", "taken out"],
    passed: ["took it out", "taken out"],
    changed: ["changed it", "changed"],
    back: ["changed it", "changed"],
  }[change] as [string, string];
  const where = savedByWords(by);
  return by === "agent"
    ? `An agent ${did} ${moment(at)}.`
    : `It was ${was}${where && ` ${where}`} ${moment(at)}.`;
}

function Different({
  change,
  names,
  you,
}: {
  change: RecordChange;
  names: Record<string, string>;
  you: string | null;
}) {
  const { was, now, answer } = change;
  if (
    answer ||
    change.change !== "changed" ||
    was === undefined ||
    now === undefined
  ) {
    const said = changeSaid(change, names, you);
    return (
      <p>
        <Says {...said} />
      </p>
    );
  }
  const { told, isMore } = differencesOf(change, names);
  return (
    <>
      {told.map((one, i) =>
        one.of === undefined ? (
          <p key={i}>{"says" in one && one.says}</p>
        ) : (
          <section key={i} className="change-field">
            <h3>{one.of.replace(/^“(.*)”$/, "$1")}</h3>
            {"says" in one ? (
              <>
                {one.was && (
                  <p>
                    <small>Until then</small> {one.was}
                  </p>
                )}
                <p className="is-now">
                  <small>Now</small> {one.now || "Nothing"}
                </p>
              </>
            ) : (
              <ChangedLines was={one.was} now={one.now} />
            )}
          </section>
        ),
      )}
      {(isMore || !told.length) && (
        <p className="history-quiet">
          {told.length
            ? "How it is stored is different too."
            : "How it is stored is different."}
        </p>
      )}
    </>
  );
}

/** Every change of it, also of before the time. */
function Steps({
  id,
  time,
  first,
  you,
}: {
  id: string;
  time: string;
  first: RecordHistory;
  you: string | null;
}) {
  const [older, setOlder] = useState<RecordHistory[]>([]),
    [error, setError] = useState("");
  const pages = [first, ...older],
    steps = pages.flatMap((page) => page.steps),
    next = pages.at(-1)!.next;
  // One change alone stands above already.
  if (steps.length < 2 && first.change) return null;
  const names = Object.assign({}, ...pages.map((page) => page.names)) as Record<
    string,
    string
  >;
  return (
    <section className="change-steps">
      <h3>
        {next !== undefined
          ? "Every change of it"
          : steps.at(-1)?.change === "new"
            ? `Changed ${often(steps.length - 1)} since it was written down`
            : // What came before the oldest was not kept, or came from another
              // checkout: they are not all there were.
              "The changes of it that are known"}
      </h3>
      <ol>
        {steps.map((step) => (
          <Step
            key={step.revision}
            step={step}
            time={time}
            names={names}
            you={you}
          />
        ))}
      </ol>
      {next !== undefined && (
        <Button
          onClick={() => {
            setError("");
            readUntilAnswered(
              pathOf({ id, before: next }),
              new AbortController().signal,
            )
              .then((page) =>
                setOlder((old) => [...old, page as RecordHistory]),
              )
              .catch((reason: unknown) => setError(String(reason)));
          }}
        >
          Show older
        </Button>
      )}
      {error && <p role="alert">Not read: {error}</p>}
    </section>
  );
}

function Step({
  step,
  time,
  names,
  you,
}: {
  step: RecordStep;
  time: string;
  names: Record<string, string>;
  you: string | null;
}) {
  const who = savedByWords(step.by),
    isWhole =
      step.change === "changed" &&
      !step.answer &&
      step.was !== undefined &&
      step.now !== undefined;
  return (
    <li>
      <p className="history-quiet">
        <time dateTime={step.at}>{capital(moment(step.at))}</time>
        {who && `, ${who}`}
      </p>
      {isWhole ? (
        // One looks closely here: all of it is said.
        <AllDifferent change={step} names={names} />
      ) : (
        <p>
          {step.change === "new"
            ? "Written down. "
            : step.change === "gone"
              ? "Taken out. "
              : ""}
          <Says {...changeSaid(step, names, you)} />
        </p>
      )}
      {step.change !== "gone" && (
        <a className="text-link" href={asItWas(step.id, step.revision, time)}>
          The plan as it was then
        </a>
      )}
    </li>
  );
}

/** Every difference in a sentence of its own. */
function AllDifferent({
  change,
  names,
}: {
  change: RecordChange;
  names: Record<string, string>;
}) {
  const { told, isMore } = differencesOf(change, names);
  return (
    <>
      {told.map((one, i) => (
        <p key={i}>
          {"says" in one ? (
            <Says says={one.says} {...(one.now ? { now: one.now } : {})} />
          ) : (
            `${one.of} has other words now.`
          )}
        </p>
      ))}
      {(isMore || !told.length) && <p>How it is stored is different.</p>}
    </>
  );
}
