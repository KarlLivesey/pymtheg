// SPDX-License-Identifier: MIT
// Beside the changes, the chosen record: what it was and is, why, the way to
// the plan as it was, and every change of it before.
import { useLayoutEffect, useRef, useState } from "react";
import type {
  RecordChange,
  RecordHistory,
} from "../../../src/shared/plan-changes";
import { writeAddress } from "../address";
import { moment } from "../home/moment";
import { NotRead } from "../home/NotRead";
import { useRead } from "../home/useRead";
import { ChangedLines } from "../plan/ChangedLines";
import { useWhy, WhyPart } from "../questions/WhyPart";
import { IconButton } from "../ui/IconButton";
import { Says } from "./ChangeLines";
import { asItWas, hadWords, PlanThen, recordPath, Steps } from "./RecordSteps";
import { changeSaid, differencesOf, savedByWords } from "./change-words";

export function ChangeSide({
  id,
  time,
  since,
  round,
  you,
  active,
  onClose,
}: {
  id: string;
  /** As the address has it. */
  time: string;
  /** The time whose changes are listed. */
  since: string | undefined;
  round: number;
  you: string | null;
  /** The version that is the plan of today: nothing leads there as "then". */
  active: string;
  onClose: () => void;
}) {
  const [again, setAgain] = useState(0);
  const read = useRead<RecordHistory>(
      recordPath({ id, since }),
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
    title = latest?.title ?? id,
    // One change alone stands on top already.
    isAlone = !!found?.change && found.steps.length === 1;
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
          <p className="history-quiet">{doneWords(found, latest)}</p>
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
              <a
                className="text-link"
                href={asItWas(found.idBefore ?? id, found.before, time, id)}
              >
                See it as it was before
              </a>
            )}
            {/* Where there are more, each of them has its own below. */}
            {isAlone && (
              <PlanThen step={found.steps[0]!} time={time} active={active} />
            )}
          </p>
          {!isAlone && (
            <Steps
              key={`${since} ${round}`}
              id={id}
              time={time}
              first={found}
              you={you}
              active={active}
            />
          )}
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
/** "An agent changed it today, 08:18."; of one that is new, who made it. */
function doneWords({ change, made }: RecordHistory, latest: RecordChange) {
  const saved = change?.change === "new" && made ? made : latest,
    { by, at, agent = "An agent" } = saved,
    // It was there before under another ID.
    kind = latest.change === "new" && latest.hadId ? "changed" : latest.change;
  const [did, was] = {
    new: ["wrote it down", "written down"],
    gone: ["took it out", "taken out"],
    passed: ["took it out", "taken out"],
    changed: ["changed it", "changed"],
    back: ["changed it", "changed"],
  }[kind] as [string, string];
  const where = savedByWords(saved);
  return by === "agent"
    ? `${agent} ${did} ${moment(at)}.`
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
        {change.hadId && `${hadWords(change.hadId)} `}
        <Says {...said} />
      </p>
    );
  }
  const { told, isMore } = differencesOf(change, names);
  return (
    <>
      {change.hadId && <p>{hadWords(change.hadId)}</p>}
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
      {(isMore || !(told.length || change.hadId)) && (
        <p className="history-quiet">
          {told.length
            ? "How it is stored is different too."
            : "How it is stored is different."}
        </p>
      )}
    </>
  );
}
