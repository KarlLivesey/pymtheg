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
  question: "to answer",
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
  onOpen,
  onAll,
  onVersion,
  onRetry,
}: {
  list: Read<PlanList>;
  /** When the first record is done, as it says itself: "" says nothing,
   * undefined is not known. */
  acceptance: string | undefined;
  onOpen: (record: string) => void;
  onAll: () => void;
  onVersion: () => void;
  onRetry: () => void;
}) {
  const version = list.value?.version;
  const [first, ...rest] = list.value?.items ?? [];
  return (
    <section className="home-next" aria-labelledby="home-next-title">
      <header>
        <h2 id="home-next-title">Next to build</h2>
        {version?.open && version.total > 0 && (
          <VersionProgress version={version} onOpen={onVersion} />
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
      ) : (
        <NoneLeft version={version} onVersion={onVersion} />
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

/** No record is left to build: what there is to do instead. */
function NoneLeft({
  version,
  onVersion,
}: {
  version: PlanListVersion | undefined;
  onVersion: () => void;
}) {
  const [title, say, act] = !version
    ? [
        "No version is open",
        "A version says what is built now, and in which order.",
        "Start a version",
      ]
    : !version.open
      ? [
          "No version is open",
          `${version.title || version.id} is finished. The next says what is built now.`,
          "Start the next version",
        ]
      : version.total
        ? [
            "Everything in this version is built",
            "Finish it, and start the next with what is still to come.",
            "Finish the version",
          ]
        : [
            "Nothing is planned in this version yet",
            "Plan the records that come first.",
            "Plan records",
          ];
  return (
    <div className="home-none">
      <h3>{title}</h3>
      <p>{say}</p>
      <Button look="primary" onClick={onVersion}>
        {act}
      </Button>
    </div>
  );
}
