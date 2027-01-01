// SPDX-License-Identifier: MIT
// Another line of the plan, which came with the history of another checkout:
// what is different in it, and what is to become of it.
import { object } from "../../../src/shared/guards";
import { useRef } from "react";
import type { ShownState } from "../../../src/architecture/plan-shown-state";
import type {
  ComparedRecord,
  FirstOf,
  PlanCompared,
} from "../../../src/shared/plan-compared";
import { few } from "../../../src/shared/project-sentence";
import { writeAddress } from "../address";
import { useRead } from "../home/useRead";
import { StateMark } from "../ui/StateMark";
import { shownItemState } from "../ui/state";
import { BranchAnswers, type Branch } from "./BranchAnswers";
import { Says } from "./ChangeLines";
import { besideSaid, besideSentence, changeSaid } from "./change-words";
import {
  DifferenceWaits,
  DocumentChanges,
  useDifference,
} from "./DocumentChanges";
import "./branch-page.css";

export function BranchPage({
  branch,
  round,
  onChanged,
  onTaken,
}: {
  branch: Branch;
  /** Changes with the plan: what is different is read again. */
  round: number;
  /** Somebody looked at it, or took that back. */
  onChanged: () => Promise<unknown>;
  /** The plan is as it is there. */
  onTaken: () => void;
}) {
  const { last, error, retry } = useDifference(branch.id, { round }),
    answers = useRef<HTMLElement>(null),
    differs = last && besideSentence(last);
  return (
    <section className="branch-page" aria-label="Another line of this plan">
      {!last ? (
        <DifferenceWaits error={error} retry={retry} />
      ) : (
        <>
          {error && (
            <p role="alert">
              What is different could not be read again, and this is from
              before: {error}{" "}
              <button type="button" className="text-link" onClick={retry}>
                Try again
              </button>
            </p>
          )}
          <h2>{differs ?? "It says the same as the plan of today."}</h2>
          {differs && (
            <p>
              <button
                type="button"
                className="text-link"
                onClick={() => {
                  answers.current?.scrollIntoView({ block: "nearest" });
                  answers.current?.focus({ preventScroll: true });
                }}
              >
                Decide what to do with it
              </button>
            </p>
          )}
          <Different of={last} branch={branch.id} round={round} />
          <BranchAnswers
            ref={answers}
            branch={branch}
            isSame={!differs}
            comparedWith={last.previous}
            waits={
              error
                ? "What is different has to be read again first."
                : undefined
            }
            onChanged={onChanged}
            onTaken={onTaken}
          />
        </>
      )}
    </section>
  );
}

function Different({
  of: { records, documents },
  branch,
  round,
}: {
  of: PlanCompared;
  branch: string;
  round: number;
}) {
  const names = records?.names ?? { was: {}, now: {} },
    { added, changed, removed } = records ?? {};
  // Those that the plan of today has stand as they do everywhere else.
  const ids = [changed, removed].flatMap((some) =>
      (some?.first ?? []).filter(isPlanned).slice(0, atOnce).map(bare),
    ),
    states = useRead<Record<string, ShownState>>(
      ids.length
        ? `architecture/code-status?${new URLSearchParams(ids.map((id) => ["id", id])).toString()}`
        : null,
      round,
    ).value;
  const there = (one: ComparedRecord) =>
      writeAddress({ view: "plan", record: one.id, rev: branch }),
    here = (one: ComparedRecord) =>
      writeAddress({ view: "plan", record: one.id });
  const onlyIn = (one: ComparedRecord, change: "new" | "gone") =>
    one.was === undefined && one.now === undefined
      ? undefined
      : changeSaid(
          {
            ...{ is: "record", at: "", by: null, times: 1, change },
            ...{ ...one, id: bare(one) },
          },
          change === "new" ? names.now : names.was,
          null,
        );
  return (
    <>
      <Records
        name="Different there"
        of={changed}
        states={states}
        hrefOf={there}
        saidOf={(one) => besideSaid(one, names)}
      />
      <Records
        name="Only there"
        of={added}
        hrefOf={there}
        saidOf={(one) => onlyIn(one, "new")}
      />
      <Records
        name="Only in the plan of today"
        of={removed}
        states={states}
        hrefOf={here}
        saidOf={(one) => onlyIn(one, "gone")}
      />
      {documents.count + documents.removed.count > 0 && (
        <section>
          <h3>Documents</h3>
          <DocumentChanges
            of={documents}
            gone="is only in the plan of today."
            saidOf={({ isNew }) => (isNew ? "only there" : "different")}
          />
        </section>
      )}
      {!!(changed?.count || added?.count) && (
        <p className="history-quiet">
          To take over one of them, open it there and change it here by hand.
        </p>
      )}
    </>
  );
}
/** So many stand there at once; the others are a press away. */
const atOnce = 5;
const isPlanned = ({ id }: ComparedRecord) => id.startsWith("plan:");
/** As it is in either of the two: the kind of one that is too long to send is
 * not known. */
const kindOf = ({ was, now }: ComparedRecord): string => {
  const kind = [now, was].flatMap((one) =>
    object(one) && typeof one.kind === "string" ? one.kind : [],
  )[0];
  return kind ?? "";
};

const bare = ({ id }: ComparedRecord) => id.replace(/^plan:/, "");

function Records({
  name,
  of,
  states,
  hrefOf,
  saidOf,
}: {
  name: string;
  of: FirstOf | undefined;
  states?: Record<string, ShownState> | null;
  hrefOf: (one: ComparedRecord) => string;
  saidOf: (one: ComparedRecord) => Parameters<typeof Says>[0] | undefined;
}) {
  if (!of?.count) return null;
  const { count, first } = of;
  const lines = first.map((one) => {
    const said = saidOf(one),
      state = states?.[bare(one)]?.state,
      stands = state && shownItemState(state, kindOf(one));
    return (
      <li key={one.id}>
        <a className="history-line" href={hrefOf(one)}>
          <span className="history-mark">
            {stands && (
              <StateMark state={stands}>
                <span className="sr-only">{stands.word}</span>
              </StateMark>
            )}
          </span>
          <strong className="history-name">{one.title}</strong>
          {said && <Says {...said} />}
        </a>
      </li>
    );
  });
  return (
    <section>
      <h3>{name}</h3>
      <ul>{lines.slice(0, atOnce)}</ul>
      {count > atOnce && (
        <details>
          <summary>and {few(count - atOnce, "more", "more")}</summary>
          <ul>
            {lines.slice(atOnce)}
            {count > first.length && (
              <li>and {(count - first.length).toLocaleString("en")} others</li>
            )}
          </ul>
        </details>
      )}
    </section>
  );
}
