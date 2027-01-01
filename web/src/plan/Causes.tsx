// SPDX-License-Identifier: MIT
// What needs attention, each cause once: on the left what has happened, beside
// it the one that is open, with what it was and is and the records that rest on
// it. Where there is no room for both, one after the other.
import {
  Fragment,
  useCallback,
  useLayoutEffect,
  useRef,
  useState,
  type ComponentProps,
} from "react";
import {
  mostFitting,
  type CauseRecords,
  type CauseSort,
  type PlanCauses,
  type RestingRecord,
  type StillFits,
} from "../../../src/shared/plan-list";
import { capital, few } from "../../../src/shared/project-sentence";
import { writeAddress } from "../address";
import { api } from "../api";
import { shownRecordId } from "../display";
import { isFocusFree } from "../free-focus";
import type { Saved } from "../../../src/shared/plan-changes";
import { savedByWords } from "../history/change-words";
import { dayName, moment, shortMoment } from "../home/moment";
import { NotRead } from "../home/NotRead";
import { RecordLink } from "../home/RecordLink";
import { ReindexCode } from "../ReindexCode";
import { useSavingWaits } from "../SaveButton";
import { Button } from "../ui/Button";
import { Empty } from "../ui/Empty";
import { shownListed } from "../ui/state";
import { tellDone } from "../ui/undo";
import { useTalkInTurns } from "../useCompactArchitecture";
import { usePanelRead } from "../usePanelRead";
import { TargetChange } from "./TargetChange";
import "./causes.css";

const groups: Record<CauseSort, string> = {
  changed: "Changed under others",
  dropped: "Dropped under others",
  differs: "Code and plan",
  broken: "Not found",
  undecided: "To be decided",
  other: "Look at these too",
};
/** What has happened comes before what is to be decided. */
const order: readonly CauseSort[] = [
  "changed",
  "dropped",
  "differs",
  "broken",
  "undecided",
  "other",
];
/** So many of a group stand there before one asks for more; of the records of
 * one cause a page. */
const atFirst = 5,
  further = 20,
  page = 10;
/** "changed by Claude today": where nobody is known for it, only when. */
function changedWords(saved: Saved, when: string) {
  const by = savedByWords(saved);
  return `changed${by && ` ${by}`} ${when}`;
}
/** One of these opens here; any other is a record, which opens itself. */
const isShared = (sort: CauseSort) => sort === "changed" || sort === "dropped";

export function Causes({
  cause,
  isRecordOpen,
  selected,
  changes,
  onCause,
  onOpen,
  onRecords,
  onQuestions,
  onWithoutCheck,
  onCodeRead,
  onChanged,
}: {
  /** The one that is open; none is the list. */
  cause: string;
  /** A record stands beside the list, in the place of a cause. */
  isRecordOpen: boolean;
  selected: string | undefined;
  /** Something else whenever it is to be read again. */
  changes: string;
  onCause: (cause: string) => void;
  onOpen: (id: string, name: string) => void;
  /** To the list of the records. */
  onRecords: () => void;
  /** To the questions among them. */
  onQuestions: () => void;
  onWithoutCheck: () => void;
  onCodeRead: () => void;
  onChanged: () => void;
}) {
  const [shown, setShown] = useState<Partial<Record<CauseSort, number>>>({});
  const limit = Math.max(atFirst, ...Object.values(shown));
  const { last, error, retry } = usePanelRead<PlanCauses>(
    `architecture/plan-causes?limit=${limit}`,
    changes,
    "",
    "causes",
  );
  const inTurns = useTalkInTurns();
  // Where one takes the place of the other, the focus goes with it.
  const box = useRef<HTMLDivElement>(null),
    before = useRef("");
  useLayoutEffect(() => {
    const list = box.current?.querySelector<HTMLElement>(".causes-list");
    const to = cause
      ? inTurns && box.current?.querySelector<HTMLElement>(".causes-back")
      : before.current &&
        // Where nothing rests on it any more, to what is left.
        (list?.querySelector<HTMLElement>(
          `[data-cause="${CSS.escape(before.current)}"]`,
        ) ??
          list);
    before.current = cause;
    if (to && isFocusFree(to)) to.focus({ preventScroll: to === list });
  }, [cause, inTurns]);
  const sections = order.flatMap(
    (sort) => last?.sections.find((one) => one.sort === sort) ?? [],
  );
  if (!last) return <NotRead error={error} rows={8} onRetry={retry} />;
  const { open, others } = last.questions;
  return (
    <div
      ref={box}
      className="causes"
      data-open={cause || undefined}
      data-beside={isRecordOpen || undefined}
    >
      <nav
        className="causes-list"
        aria-label="What needs attention"
        tabIndex={-1}
      >
        {last.noCode && (
          <div className="causes-code">
            <p>
              The code has not been read yet, so this cannot tell what is out of
              step.
            </p>
            <ReindexCode first onIndexed={onCodeRead} focusTarget={box} />
          </div>
        )}
        {last.unread && (
          <p className="causes-code">
            What the code says of the plan is not known: {last.unread}
          </p>
        )}
        {!sections.length && !last.withoutCheck && !others && (
          <Empty title={`Nothing ${open ? "in the plan " : ""}needs attention`}>
            <p>
              {open > 0 && (
                <>
                  {capital(few(open, "question is", "questions are"))} open.{" "}
                  <a
                    className="text-link"
                    href={writeAddress({ view: "plan", show: "questions" })}
                  >
                    Look at {open === 1 ? "it" : "them"} in Talk
                  </a>
                  .{" "}
                </>
              )}
              These checks find gaps; they do not prove that the plan is
              complete.
            </p>
          </Empty>
        )}
        {sections.map(({ sort, total, lines }) => {
          const some = shown[sort] ?? atFirst,
            left = total - Math.min(some, lines.length);
          return (
            <section key={sort} aria-label={groups[sort]}>
              <h3>
                {groups[sort]} <small>{total.toLocaleString("en")}</small>
              </h3>
              <ul>
                {lines.slice(0, some).map((line) => (
                  <li key={line.cause}>
                    <button
                      type="button"
                      data-cause={line.cause}
                      aria-current={
                        (isShared(sort) ? cause : selected) === line.cause ||
                        undefined
                      }
                      onClick={() =>
                        isShared(sort)
                          ? onCause(line.cause)
                          : onOpen(line.cause, line.name)
                      }
                    >
                      {isShared(sort) ? (
                        <>
                          <strong>{capital(line.brief)}</strong>
                          <small>
                            {capital(few(line.resting, "rests", "rest"))} on it
                            {line.changed &&
                              ` · ${changedWords(line.changed, dayName(new Date(line.changed.at), new Date()))}`}
                          </small>
                        </>
                      ) : (
                        <>
                          <strong>
                            {line.name} <code>{shownRecordId(line.cause)}</code>
                          </strong>
                          {sort === "undecided" && line.answered && (
                            <small>{line.answered}</small>
                          )}
                          {sort !== "undecided" && (
                            <small>
                              {line.brief}
                              {line.more > 0 && `, and ${line.more} more`}
                            </small>
                          )}
                        </>
                      )}
                    </button>
                  </li>
                ))}
              </ul>
              {left > 0 && (
                <button
                  type="button"
                  className="text-link causes-more"
                  onClick={() => setShown({ ...shown, [sort]: some + further })}
                >
                  {left.toLocaleString("en")} more
                </button>
              )}
            </section>
          );
        })}
        {last.withoutCheck > 0 && (
          <section aria-label="Can wait">
            <h3>Can wait</h3>
            <p>
              <button
                type="button"
                className="text-link"
                onClick={onWithoutCheck}
              >
                {capital(few(last.withoutCheck, "record", "records"))}
              </button>{" "}
              {last.withoutCheck === 1
                ? "does not say when it is done"
                : "do not say when they are done"}
            </p>
          </section>
        )}
        {others > 0 && (
          <section aria-label="Questions">
            <h3>Questions</h3>
            <p>
              <button type="button" className="text-link" onClick={onQuestions}>
                {capital(few(others, "question", "questions"))}
              </button>{" "}
              {others === 1 ? "rests" : "rest"} on something that is not as it
              was
            </p>
          </section>
        )}
        {last.records > 0 && (
          <p>
            <button type="button" className="text-link" onClick={onRecords}>
              {last.records === 1
                ? "Show the record"
                : `Show the ${last.records.toLocaleString("en")} records`}
            </button>
          </p>
        )}
      </nav>
      {!isRecordOpen && (
        <div className="causes-one">
          {cause ? (
            <>
              <button
                type="button"
                className="button way-back causes-back"
                onClick={() => onCause("")}
              >
                ← Needs attention
              </button>
              <One
                key={cause}
                cause={cause}
                changes={changes}
                onOpen={onOpen}
                onChanged={onChanged}
                onGone={() => onCause("")}
              />
            </>
          ) : (
            sections.length > 0 && (
              <p className="muted">
                Choose one to see what it was and is, and what rests on it.
              </p>
            )
          )}
        </div>
      )}
    </div>
  );
}

/** What changed, and who rests on it. */
function One({
  cause,
  changes,
  onOpen,
  onChanged,
  onGone,
}: {
  cause: string;
  changes: string;
  onOpen: (id: string, name: string) => void;
  onChanged: () => void;
  onGone: () => void;
}) {
  const [limit, setLimit] = useState(page);
  const { last, error, retry } = usePanelRead<CauseRecords>(
    `architecture/cause-records?cause=${encodeURIComponent(cause)}&limit=${limit}`,
    changes,
    "",
    cause,
  );
  /** Nobody is ticked before somebody does it. */
  const [ticked, setTicked] = useState<ReadonlySet<string>>(new Set());
  /** The plan as each comparison here shows it, by what was seen then. */
  const [compared, setCompared] = useState<Record<string, string>>({});
  const onCompared = useCallback(
    (then: string, revision: string) =>
      setCompared((old) => ({ ...old, [then]: revision })),
    [],
  );
  const [refused, setRefused] = useState<Record<string, string>>({});
  const [trouble, setTrouble] = useState("");
  const [isSaving, setSaving] = useState(false);
  const savingWaits = useSavingWaits();
  const heading = useRef<HTMLHeadingElement>(null);
  // What was pressed goes with the last of them.
  const isLeft = last?.total !== 0;
  useLayoutEffect(() => {
    const { current } = heading;
    if (!isLeft && current && isFocusFree(current))
      current.focus({ preventScroll: true });
  }, [isLeft]);
  if (!last) return <NotRead error={error} rows={6} onRetry={retry} />;
  const { name, brief, reason, changed, canFit, total, items, revision } = last;
  if (!total)
    return (
      <>
        <h2 ref={heading} tabIndex={-1}>
          {name}
        </h2>
        <p>Nothing rests on it any more that somebody has to look at.</p>
        <Button onClick={onGone}>Show what is left</Button>
      </>
    );
  // Who was looked at when it said something else compares with that.
  const seenThen = new Map<string, RestingRecord[]>();
  for (const one of items) {
    const then = one.since?.seen ?? "";
    seenThen.set(then, [...(seenThen.get(then) ?? []), one]);
  }
  // Nobody says it before what it was and is stands there, all of it.
  const seenIn = new Set([...seenThen.keys()].map((then) => compared[then])),
    isCompared = !seenIn.has(undefined),
    /** What is said is said of one plan: until each shows the same one waits. */
    seen = seenIn.size === 1 ? [...seenIn][0] : undefined;
  /** Then it tells nothing of one of them. */
  const isOneDay =
    new Set(
      items.map(({ since }) => since && new Date(since.at).toDateString()),
    ).size === 1;
  const canTick = (one: RestingRecord) =>
      canFit && !one.also.length && !one.isTwice,
    free = items.filter(canTick),
    chosen = free.filter(({ id }) => ticked.has(id)),
    /** One save takes no more. */
    atOnce = free.slice(0, mostFitting),
    isAll = chosen.length >= atOnce.length,
    isFull = chosen.length >= mostFitting;
  const choose = (ids: Iterable<string>) => {
    setTicked(new Set(ids));
    setRefused({});
    setTrouble("");
  };
  async function save() {
    const records = chosen.map(({ id }) => id);
    if (!seen) return;
    setSaving(true);
    setTrouble("");
    try {
      const answer = (await api("architecture/still-fits", {
        ...{ cause, records, revision: seen },
      })) as StillFits;
      if ("refused" in answer) {
        setRefused(
          Object.fromEntries(answer.refused.map(({ id, why }) => [id, why])),
        );
        setTrouble("Nothing was saved: not all of them can be said to fit.");
        onChanged();
        return;
      }
      setTicked(new Set());
      heading.current?.focus({ preventScroll: true });
      onChanged();
      tellDone({
        text: `Said that ${few(records.length, "record still fits", "records still fit")}`,
        undo: async () => {
          await api("architecture/still-fits/undo", {
            ...{ saved: answer.saved, records },
          });
          onChanged();
        },
        here: () => !!heading.current?.getClientRects().length,
        focus: () => heading.current?.focus({ preventScroll: true }),
      });
    } catch (e) {
      setTrouble(e instanceof Error ? e.message : String(e));
    } finally {
      setSaving(false);
    }
  }
  const isOff = isSaving || !!savingWaits || !seen;
  return (
    <section className="cause" aria-label={name}>
      <h2 ref={heading} tabIndex={-1}>
        {capital(brief)}
      </h2>
      <p className="muted">
        {reason && <>{capital(reason)}. </>}
        {changed && <>{capital(changedWords(changed, moment(changed.at)))}. </>}
        {cause.startsWith("plan:") && (
          <button
            type="button"
            className="text-link"
            onClick={() => onOpen(cause, name)}
          >
            Open the record
          </button>
        )}
      </p>
      {[...seenThen].map(([then, records], i) => (
        <Fragment key={then}>
          {canFit && (
            <Compared
              then={then}
              onCompared={onCompared}
              target={cause}
              before={records[0]!.since?.revision}
              after={revision}
              nameOf={shownRecordId}
            />
          )}
          <h3>
            {i === 0
              ? `${capital(few(total, "record rests", "records rest"))} on it. ${
                  canFit
                    ? total === 1
                      ? "Does it still fit?"
                      : "Which of them still fit?"
                    : total === 1
                      ? "What becomes of it?"
                      : "What becomes of each?"
                }`
              : `${capital(few(records.length, "was", "were"))} looked at with other words`}
          </h3>
          {i === 0 && free.length > 1 && isCompared && (
            <p>
              <button
                type="button"
                className="text-link"
                onClick={() => choose(isAll ? [] : atOnce.map(({ id }) => id))}
              >
                {isAll
                  ? `Untick all ${chosen.length}`
                  : free.length > mostFitting
                    ? `Tick these ${mostFitting}`
                    : `Tick all ${free.length}`}
              </button>
              {free.length > mostFitting && (
                <small className="muted">
                  {" "}
                  One save takes {mostFitting} at most.
                </small>
              )}
            </p>
          )}
          <ul className="cause-records">
            {records.map((one) => (
              <Resting
                key={one.id}
                one={one}
                canTick={canTick(one)}
                isIndented={free.length > 0}
                looked={isOneDay ? undefined : one.since?.at}
                isTicked={ticked.has(one.id)}
                isOff={!isCompared || (isFull && !ticked.has(one.id))}
                why={refused[one.id]}
                onTick={(on) =>
                  choose(
                    on
                      ? [...ticked, one.id]
                      : [...ticked].filter((id) => id !== one.id),
                  )
                }
                onOpen={() => onOpen(one.id, one.name)}
              />
            ))}
          </ul>
        </Fragment>
      ))}
      {total > items.length && (
        <button
          type="button"
          className="text-link"
          onClick={() =>
            setLimit(limit < mostFitting ? limit + page : limit + mostFitting)
          }
        >
          {(total - items.length).toLocaleString("en")} more
        </button>
      )}
      {chosen.length > 0 && (
        <p>
          <Button
            look="primary"
            aria-disabled={isOff || undefined}
            title={savingWaits}
            onClick={() => {
              if (!isOff) void save();
            }}
          >
            {chosen.length === 1
              ? "This one still fits"
              : `These ${chosen.length} still fit`}
          </Button>{" "}
          <small className="muted">
            A later change is shown again.
            {chosen.length > 1 && " One undo takes all back."}
          </small>
        </p>
      )}
      {trouble && <p role="alert">{trouble}</p>}
      {!canFit && (
        <p className="muted">
          {cause.startsWith("source:")
            ? "Open each to compare it with the design, and to say that it still fits."
            : "Open each to drop it too, or to take the connection off. Nothing is done for all at once."}
        </p>
      )}
    </section>
  );
}

/** It says which of several it is once it stands there. */
function Compared({
  then,
  onCompared,
  ...change
}: Omit<ComponentProps<typeof TargetChange>, "onShown"> & {
  then: string;
  onCompared: (then: string, revision: string) => void;
}) {
  const onShown = useCallback(
    (revision: string) => onCompared(then, revision),
    [then, onCompared],
  );
  return <TargetChange {...change} onShown={onShown} />;
}

function Resting({
  one: { id, name, state, also, isTwice, isUndecided },
  canTick,
  isIndented,
  looked,
  isTicked,
  isOff,
  why,
  onTick,
  onOpen,
}: {
  one: RestingRecord;
  canTick: boolean;
  /** Others have a tick before their name. */
  isIndented: boolean;
  /** When it was looked at last, where that is not the same for all. */
  looked: string | undefined;
  isTicked: boolean;
  /** It cannot be ticked now. */
  isOff: boolean;
  /** Why the server would not take it. */
  why: string | undefined;
  onTick: (on: boolean) => void;
  onOpen: () => void;
}) {
  return (
    <li>
      {canTick ? (
        <input
          type="checkbox"
          aria-label={`${name} still fits`}
          checked={isTicked}
          disabled={isOff}
          onChange={(event) => onTick(event.target.checked)}
        />
      ) : (
        isIndented && <span className="no-tick" />
      )}
      <div>
        <RecordLink id={id} className="text-link" onOpen={onOpen}>
          {name}
        </RecordLink>{" "}
        <code>{shownRecordId(id)}</code>
        {also.length > 0 && (
          <small>
            {also[0]} too{also.length > 1 && `, and ${also.length - 1} more`}.
            Look at {also.length > 1 ? "all" : "both"} in the record.
          </small>
        )}
        {isTwice && (
          <small>
            Another record has this ID too: first give each its own.
          </small>
        )}
        {isUndecided && (
          <small>Still to be decided itself: that stays open.</small>
        )}
        {why && <small role="alert">{why}</small>}
      </div>
      <small className="muted">
        {shownListed(state).word}
        {looked && ` · not looked at since ${shortMoment(looked)}`}
      </small>
    </li>
  );
}
