// SPDX-License-Identifier: MIT
// What to build next: the first record of the open version large enough to
// begin with, then those after it in build order.
import type {
  PlanList,
  PlanListRow,
  PlanListVersion,
} from "../../../src/shared/plan-list";
import { shownRecordId } from "../display";
import { Button } from "../ui/Button";
import { StateMark } from "../ui/StateMark";
import { shownItemState } from "../ui/state";
import { NotRead } from "./NotRead";
import { RecordLink } from "./RecordLink";
import type { Read } from "./useRead";
import { VersionProgress } from "./VersionProgress";

/** Settled by a person's answer, not by code. */
const toAnswer: Record<string, string> = {
  decision: "to decide",
  risk: "to settle",
};

/** Kinds that have to say when they are done (as the plan's checks do). */
const toCheck = ["requirement", "test"];

/** The first sentence, or as much of it as a line or two hold. */
export function firstSentence(text: string): string {
  const flat = text.replace(/\s+/g, " ").trim();
  return /^.*?[.!?](?=\s|$)/.exec(flat)?.[0] ?? flat;
}

export function NextToBuild({
  list,
  acceptance,
  noRecords,
  onQuestions,
  onOpen,
  onAll,
  onVersion,
  onDocuments,
  onRetry,
}: {
  list: Read<PlanList>;
  /** When the first record is done, as it says itself: "" says nothing,
   * undefined is not known. */
  acceptance: string | undefined;
  /** The plan holds documents only. */
  noRecords: boolean;
  onQuestions: () => void;
  onOpen: (record: string) => void;
  onAll: () => void;
  onVersion: (inForm: boolean) => void;
  onDocuments: () => void;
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
        {version?.open && version.total > 0 && (
          <VersionProgress version={version} onOpen={() => onVersion(false)} />
        )}
      </header>
      {!list.value ? (
        <NotRead error={list.error} rows={5} onRetry={onRetry} />
      ) : first ? (
        <>
          <First row={first} acceptance={acceptance} onOpen={onOpen} />
          {rest.length > 0 && (
            <ol>
              {rest.map((row) => (
                <li key={row.id}>
                  <RecordLink
                    id={row.id}
                    className={`home-row ${row.trouble?.waits ? "waits" : ""}`.trim()}
                    onOpen={onOpen}
                  >
                    <Marked row={row} />
                    <span className="home-name">{row.name}</span>
                    <span className="home-why">
                      {row.trouble?.brief ?? toAnswer[row.kind]}
                    </span>
                  </RecordLink>
                </li>
              ))}
            </ol>
          )}
          <button type="button" className="text-link" onClick={onAll}>
            {list.value.total > list.value.items.length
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
        />
      )}
    </section>
  );
}

/** The mark says how it stands, its name what it is. */
const Marked = ({ row }: { row: PlanListRow }) => (
  <>
    <StateMark state={shownItemState(row.status, row.kind)}>
      <span className="sr-only">
        {shownItemState(row.status, row.kind).word}
      </span>
    </StateMark>
    <code>{shownRecordId(row.id)}</code>
  </>
);

function First({
  row,
  acceptance,
  onOpen,
}: {
  row: PlanListRow;
  acceptance: string | undefined;
  onOpen: (record: string) => void;
}) {
  const answer = toAnswer[row.kind];
  return (
    <RecordLink id={row.id} className="home-first" onOpen={onOpen}>
      <Marked row={row} />
      <span>
        <strong>{row.name}</strong>
        {row.gist && (
          <span className="home-gist">{firstSentence(row.gist)}</span>
        )}
        {row.trouble ? (
          // Where even the first waits, nothing can begin before what it
          // waits for is settled.
          <span className="home-look">{capital(row.trouble.brief)}</span>
        ) : answer ? (
          <span className="home-look">{capital(answer)}</span>
        ) : acceptance ? (
          <span className="home-quiet">
            Done when: {firstSentence(acceptance)}
          </span>
        ) : (
          acceptance === "" &&
          toCheck.includes(row.kind) && (
            <span className="home-look">Does not say when it is done</span>
          )
        )}
      </span>
    </RecordLink>
  );
}

const capital = (text: string) => text.charAt(0).toUpperCase() + text.slice(1);

/** Home of a version that was opened before there was any record. */
export const EmptyVersion = ({
  version: { id, title },
  onPlan,
}: {
  version: { id: string; title: string };
  onPlan: () => void;
}) => (
  <section className="home-next" aria-labelledby="home-next-title">
    <header>
      <h2 id="home-next-title">Next to build</h2>
      <span className="home-quiet">{title || id}</span>
    </header>
    <div className="home-none">
      <h3>{nothingPlanned[0]}</h3>
      <p>{nothingPlanned[1]}</p>
      <Button look="primary" onClick={onPlan}>
        {nothingPlanned[2]}
      </Button>
    </div>
  </section>
);
const nothingPlanned: [string, string, string] = [
  "Nothing is planned in this version yet",
  "Plan the records that come first.",
  "Plan records",
];

/** No record is left to build: what there is to do instead. */
function NoneLeft({
  version,
  noRecords,
  onVersion,
  onDocuments,
}: {
  version: PlanListVersion | undefined;
  noRecords: boolean;
  onVersion: (inForm: boolean) => void;
  onDocuments: () => void;
}) {
  const [title, say, act] = nextStep(version, noRecords);
  return (
    <div className="home-none">
      <h3>{title}</h3>
      <p>{say}</p>
      <Button
        look="primary"
        onClick={() => (noRecords ? onDocuments() : onVersion(true))}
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
