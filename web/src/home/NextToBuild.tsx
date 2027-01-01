// SPDX-License-Identifier: MIT
// What to build next: the first record of the open version large enough to
// begin with, then those after it in build order.
import { firstSentence } from "../../../src/shared/opening";
import type {
  PlanList,
  PlanListRow,
  PlanListVersion,
} from "../../../src/shared/plan-list";
import {
  askedThereWords,
  looksBuiltBriefly,
  looksBuiltWords,
  type Remarks,
} from "../../../src/shared/elsewhere";
import { capital } from "../../../src/shared/project-sentence";
import { shownRecordId } from "../display";
import { remarkOf } from "../plan/useElsewhere";
import type { IsYours } from "../plan/slates";
import { Button } from "../ui/Button";
import { StateMark } from "../ui/StateMark";
import { howItStands } from "../ui/state";
import { NotRead } from "./NotRead";
import { RecordLink } from "./RecordLink";
import type { Read } from "./useRead";

/** Settled by a person's answer, not by code. */
const toAnswer: Record<string, string> = {
  decision: "to decide",
  risk: "to settle",
};

export function NextToBuild({
  list,
  elsewhere,
  most,
  acceptance,
  unsaid,
  onWithoutCheck,
  noRecords,
  isYours,
  onQuestions,
  onOpen,
  onAll,
  onVersion,
  onDocuments,
  onNew,
  onRetry,
}: {
  list: Read<PlanList>;
  /** What is said beside records of other worktrees. */
  elsewhere: Remarks;
  /** How many are named here. */
  most: number;
  /** When the first record is done, as it says itself; "" says nothing, or is
   * not known. */
  acceptance: string;
  /** How many records do not say so. */
  unsaid: number;
  onWithoutCheck: () => void;
  /** The plan holds documents only. */
  noRecords: boolean;
  /** Whether a question is one that whoever looks is to answer. */
  isYours: IsYours;
  onQuestions: () => void;
  onOpen: (record: string) => void;
  onAll: () => void;
  onVersion: () => void;
  onDocuments: () => void;
  /** Begins a record, in its line. */
  onNew: () => void;
  onRetry: () => void;
}) {
  const version = list.value?.version;
  const questions = list.value?.questions;
  const [first, ...rest] = list.value?.items ?? [];
  return (
    <section
      className="home-next"
      aria-labelledby="home-next-title"
      tabIndex={-1}
    >
      <header>
        <h2 id="home-next-title">Next to build</h2>
      </header>
      {!list.value ? (
        <NotRead error={list.error} rows={5} onRetry={onRetry} />
      ) : first ? (
        <>
          <First
            row={first}
            remark={remarkOf(elsewhere, first)}
            acceptance={acceptance}
            isYours={isYours}
            onOpen={onOpen}
          />
          {rest.length > 0 && (
            <ol>
              {rest.slice(0, most - 1).map((row) => (
                <li key={row.id}>
                  <RecordLink
                    id={row.id}
                    className={`home-row ${row.trouble?.waits ? "waits" : ""}`.trim()}
                    onOpen={onOpen}
                  >
                    <Mark row={row} isYours={isYours} />
                    <span className="home-name">{row.name}</span>
                    <code>{shownRecordId(row.id)}</code>
                    <span className="home-why">
                      {whyOf(row, remarkOf(elsewhere, row))}
                    </span>
                  </RecordLink>
                </li>
              ))}
            </ol>
          )}
          <button type="button" className="text-link" onClick={onAll}>
            {list.value.total > most
              ? `All ${list.value.total.toLocaleString("en")} in build order`
              : "All in build order"}
          </button>
        </>
      ) : questions ? (
        <p className="home-quiet">
          Only questions are left here: what comes next is settled by{" "}
          {questions === 1 ? "an answer" : "answers"}.{" "}
          <button type="button" className="text-link" onClick={onQuestions}>
            {questions === 1
              ? "1 question"
              : `${questions.toLocaleString("en")} questions`}
          </button>
        </p>
      ) : (
        <NoneLeft
          version={version}
          noRecords={noRecords}
          onVersion={onVersion}
          onDocuments={onDocuments}
          onNew={onNew}
        />
      )}
      {unsaid > 0 && (
        <button
          type="button"
          className="text-link home-unsaid"
          onClick={onWithoutCheck}
        >
          {unsaid === 1
            ? "1 record does not say when it is done"
            : `${unsaid.toLocaleString("en")} records do not say when they are done`}
        </button>
      )}
    </section>
  );
}

/** What is wrong with it, else where else it is, else what it waits for. */
function whyOf(
  { trouble, kind }: PlanListRow,
  remark: Remarks[string] | undefined,
): string | undefined {
  if (trouble && !trouble.waits) return trouble.brief;
  if (remark?.elsewhere) return looksBuiltBriefly(remark.elsewhere);
  if (trouble) return trouble.brief;
  return remark?.askedThere?.map(askedThereWords).join(", ") ?? toAnswer[kind];
}

/** The mark says how it stands, its name what it is. */
function Mark({ row, isYours }: { row: PlanListRow; isYours: IsYours }) {
  const shown = howItStands({ ...row, state: row.status }, isYours);
  return (
    <StateMark state={shown}>
      <span className="sr-only">{shown.word}</span>
    </StateMark>
  );
}

function First({
  row,
  remark,
  acceptance,
  isYours,
  onOpen,
}: {
  row: PlanListRow;
  remark: Remarks[string] | undefined;
  acceptance: string;
  isYours: IsYours;
  onOpen: (record: string) => void;
}) {
  const answer = toAnswer[row.kind];
  return (
    <RecordLink id={row.id} className="home-first" onOpen={onOpen}>
      <Mark row={row} isYours={isYours} />
      <span>
        <strong>{row.name}</strong> <code>{shownRecordId(row.id)}</code>
        {row.gist && (
          <span className="home-gist">{firstSentence(row.gist)}</span>
        )}
        {[
          ...(remark?.elsewhere ?? []).map((one) =>
            looksBuiltWords(one, new Date()),
          ),
          ...(remark?.askedThere ?? []).map(askedThereWords),
        ].map((words) => (
          <span key={words} className="home-look">
            {capital(words)}
          </span>
        ))}
        {row.trouble ? (
          // Where even the first waits, nothing can begin before what it
          // waits for is settled.
          <span className="home-look">{capital(row.trouble.brief)}</span>
        ) : answer ? (
          <span className="home-look">{capital(answer)}</span>
        ) : (
          acceptance && (
            <span className="home-quiet">
              Done when: {firstSentence(acceptance)}
            </span>
          )
        )}
      </span>
    </RecordLink>
  );
}

/** Home of a version that was opened before there was any record. */
export const EmptyVersion = ({
  version: { id, title },
  onRecord,
}: {
  version: { id: string; title: string };
  /** Begins the first record. */
  onRecord: () => void;
}) => (
  <section className="home-next" aria-labelledby="home-next-title">
    <header>
      <h2 id="home-next-title">Next to build</h2>
      <span className="home-quiet">{title || id}</span>
    </header>
    <div className="home-none">
      <h3>{nothingPlanned[0]}</h3>
      <p>{nothingPlanned[1]}</p>
      <Button look="primary" onClick={onRecord}>
        {nothingPlanned[2]}
      </Button>
    </div>
  </section>
);
const nothingPlanned: [string, string, string] = [
  "Nothing is planned in this version yet",
  "Plan the records that come first.",
  "Write a record",
];

/** No record is left to build: what there is to do instead. */
function NoneLeft({
  version,
  noRecords,
  onVersion,
  onDocuments,
  onNew,
}: {
  version: PlanListVersion | undefined;
  noRecords: boolean;
  onVersion: () => void;
  onDocuments: () => void;
  onNew: () => void;
}) {
  const step = nextStep(version, noRecords);
  const [title, say, act] = step;
  return (
    <div className="home-none">
      <h3>{title}</h3>
      <p>{say}</p>
      <Button
        look="primary"
        onClick={
          noRecords ? onDocuments : step === nothingPlanned ? onNew : onVersion
        }
      >
        {act}
      </Button>
    </div>
  );
}

function nextStep(
  version: PlanListVersion | undefined,
  noRecords: boolean,
): [title: string, say: string, act: string] {
  if (noRecords)
    return [
      "There is no record yet",
      "A document’s headings can become the records to build from.",
      "Plan records from a document",
    ];
  if (!version)
    return [
      "No version is open",
      "A version is what you build next, and in which order.",
      "Start a version",
    ];
  if (!version.open)
    return [
      "No version is open",
      `${version.title || version.id} is finished. The next is what you build now.`,
      "Start the next version",
    ];
  if (version.total)
    return [
      "Everything in this version is built",
      "Finish it, and start the next with what is still to come.",
      "Finish the version",
    ];
  const gone = goneFrom(version);
  return gone
    ? [
        "Nothing is left in this version",
        `${gone} Finish it, and start the next.`,
        "Finish the version",
      ]
    : nothingPlanned;
}

/** Where the records of a version went that has none left: "All 2 records were
 * carried to the next version." */
function goneFrom({ dropped, carried, leftOut }: PlanListVersion): string {
  const ways = [
    [carried, "carried to the next version"],
    [dropped, "dropped"],
    [leftOut, "left out"],
  ] as const;
  const some = ways.filter(([n]) => n > 0);
  if (!some.length) return "";
  if (some.length === 1) {
    const [n, way] = some[0]!;
    return n === 1
      ? `Its one record was ${way}.`
      : `All ${n.toLocaleString("en")} records were ${way}.`;
  }
  return `Of its records ${some.map(([n, way]) => `${n.toLocaleString("en")} ${n === 1 ? "was" : "were"} ${way}`).join(", ")}.`;
}
