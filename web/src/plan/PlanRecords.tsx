// SPDX-License-Identifier: MIT
// The plan's list with its tools, beside the record that is open.
import {
  useLayoutEffect,
  useRef,
  useState,
  type ComponentProps,
  type ReactNode,
} from "react";
import {
  pastViews,
  type PlanList as Answer,
  type PlanListRow,
} from "../../../src/shared/plan-list";
import { RecordOwners } from "../RecordOwners";
import { isPlainKey } from "../search-keys";
import { usePhone } from "../useCompactArchitecture";
import { Button } from "../ui/Button";
import { Divider, useKeptWidth, type Widths } from "../ui/Divider";
import { Empty } from "../ui/Empty";
import { placeLeft } from "./list-place";
import { Causes } from "./Causes";
import { forView, isByCause } from "./plan-filters";
import { NoRecords } from "./NoRecords";
import { PlanList } from "./PlanList";
import { PlanTools } from "./PlanTools";
import { likelyParents } from "./likely-parents";
import type { Likely } from "../search/RecordField";
import { versionName } from "../../../src/shared/project-sentence";
import { forWhom } from "../questions/question-words";
import type { IsYours, SaidWaits } from "./slates";
import { usePlanList, type PlanFilters } from "./usePlanList";
import { useUnreadHere } from "../plan-unread";
import { Awaited } from "../ui/Awaited";
import { alikeStates } from "../ui/state";
import { isFocusFree } from "../free-focus";

const noFilters = {
  query: "",
  kind: "",
  state: "",
  owner: "",
  group: "",
  conflicts: false,
  withoutQuestions: false,
  byRecord: false,
  cause: "",
};

const widths: Widths = {
  key: "pymtheg.inspector",
  narrowest: 340,
  // The list keeps at least this much beside it.
  widest: () => window.innerWidth - 420,
};
const usualWidth = 460;

/** The first record, for a plan without any; none where a form is open. */
type NewRecord = ComponentProps<typeof NoRecords> | false;

export function PlanRecords({
  revision,
  past,
  filters: asked,
  onFilter,
  kindCounts,
  isOther,
  changes,
  selected,
  wentBack,
  onOpen,
  onFollow,
  onClose,
  onReturnToMap,
  isYours,
  yours,
  saidWaits,
  questionsOn,
  above,
  offers,
  children,
}: {
  revision: string;
  /** An earlier version of the plan is open. */
  past: boolean;
  /** It is of another line of the plan: what is different in it, and what to do
   * with it, stands above, so the list has a name. */
  isOther: boolean;
  filters: PlanFilters;
  onFilter: (change: Partial<PlanFilters>) => void;
  kindCounts: Record<string, number>;
  changes: number;
  selected: string | undefined;
  wentBack: () => boolean;
  onOpen: (id: string, name: string) => void;
  onFollow: (id: string, name: string) => void;
  onClose: () => void;
  /** Where the record was opened from the map. */
  onReturnToMap: (() => void) | undefined;
  /** Whether a question is one that whoever is here answers. */
  isYours: IsYours;
  /** All of those, by their IDs; null while that is being read, and none where
   * it cannot be. */
  yours: readonly string[] | null | undefined;
  saidWaits: SaidWaits;
  questionsOn: (record: string) => number;
  offers: NewRecord;
  /** What stands above the list. */
  above: ReactNode;
  /** The open record, given its line. */
  children: (
    row: PlanListRow | undefined,
    offers: { owners: string[]; groups: string[]; parents: Likely },
  ) => ReactNode;
}) {
  const filters = forView(asked);
  // What was next or built in an earlier version is not kept.
  const notKept = past && !pastViews.includes(filters.view);
  const byCause = !past && isByCause(filters);
  const [again, setAgain] = useState(0);
  const readAgain = () => setAgain((n) => n + 1);
  const [start] = useState(() => placeLeft(filters)?.top ?? 0);
  // Only a page of all records says who owns them and how they stand.
  const [offer, setOffer] = useState<
    Pick<Answer, "revision" | "owners" | "statuses" | "groups">
  >({ revision, owners: [], statuses: [], groups: [] });
  const listing = usePlanList(
    past ? revision : "",
    !notKept && !byCause && !(yours === null && filters.view === "next"),
    filters,
    filters.state ? alikeStates(filters.state, offer.statuses) : [],
    yours ?? undefined,
    `${changes} ${revision}`,
    start,
  );
  const search = useRef<HTMLInputElement>(null);
  const [submitted, setSubmitted] = useState<"Enter" | "ArrowDown" | null>(
    null,
  );
  const { listing: shown, own } = listing;
  const head = shown?.head;
  if (
    head &&
    (head.view === "all" || head.view === "built") &&
    offer.owners !== head.owners
  )
    setOffer(head);
  const [ownerQuery, setOwnerQuery] = useState("");
  const { view, query, kind, owner, state, group, conflicts, withoutCheck } =
    filters;
  const narrowed = !!(
    query ||
    kind ||
    owner ||
    state ||
    group ||
    conflicts ||
    head?.questions
  );
  const clear = () => {
    setOwnerQuery("");
    onFilter(noFilters);
    search.current?.focus();
  };
  // Where the record takes the place of the list, the focus goes with it.
  const back = useRef<HTMLButtonElement>(null);
  const box = useRef<HTMLDivElement>(null);
  const [kept, setWidth] = useKeptWidth(widths);
  const width = kept ?? usualWidth;
  // On what is round it too: what is said there does not lie under a record.
  useLayoutEffect(() => {
    box.current
      ?.closest<HTMLElement>(".architecture-workspace")
      ?.style.setProperty("--inspector", `${width}px`);
  }, [width]);
  const isOpen = selected !== undefined;
  // On a phone the one way back leads where one came from.
  const phone = usePhone();
  const toMap = phone ? onReturnToMap : undefined;
  // There the record stands in the place of the list, and says it (Inspector).
  const unread = useUnreadHere(
    !(isOpen && phone) && (!!shown || !!listing.error),
  );
  const leave = toMap ?? onClose;
  useLayoutEffect(() => {
    const list = back.current?.parentElement?.querySelector(".plan-list");
    const button = back.current;
    if (!isOpen || !button || list?.getClientRects().length) return;
    // Someone may be writing already, in the record or above it.
    if (isFocusFree(button)) button.focus();
  }, [isOpen]);
  // From one record to another, forwards or back, the focus goes along where
  // it was on what is gone.
  const shownBefore = useRef(selected);
  useLayoutEffect(() => {
    if (shownBefore.current === selected) return;
    const heading = box.current?.querySelector<HTMLElement>(
      ".architecture-detail h2",
    );
    if (selected && !heading) return;
    if (shownBefore.current && document.activeElement === document.body)
      heading?.focus({ preventScroll: true });
    shownBefore.current = selected;
  });
  let line: PlanListRow | undefined,
    parents: Likely = [];
  for (const rows of shown?.pages.values() ?? []) {
    line ??= rows.find((row) => row.id === selected);
    if (line && !parents.length) parents = likelyParents(rows, line.id);
  }
  return (
    <div
      ref={box}
      className={`architecture-browser plan-records ${selected === undefined ? "record-index" : "record-reader"}`}
      onKeyDown={(event) => {
        // Out of the open record.
        const at = event.target as Element;
        if (
          event.key !== "Escape" ||
          event.defaultPrevented ||
          !at.closest(".architecture-detail, .architecture-back") ||
          at.closest("input, textarea, select, dialog, [role=dialog]")
        )
          return;
        event.preventDefault();
        // Beside the list to its line, from where Escape closes it.
        const line = box.current?.querySelector<HTMLElement>(
          ".plan-row[aria-current]",
        );
        if (line?.getClientRects().length) line.focus();
        else leave();
      }}
    >
      <PlanTools
        filters={filters}
        onFilter={onFilter}
        listing={listing}
        offer={offer}
        kindCounts={kindCounts}
        search={search}
        past={past}
        onClear={clear}
        onSearchKey={(event) => {
          if (!isPlainKey(event)) return;
          if (event.key !== "Enter" && event.key !== "ArrowDown") return;
          event.preventDefault();
          setSubmitted(event.key);
        }}
        ownerPicker={
          <RecordOwners
            owners={offer.owners}
            owner={owner}
            query={ownerQuery}
            setQuery={setOwnerQuery}
            choose={(name) => onFilter({ owner: name })}
          />
        }
      />
      {above}
      {isOther && (
        <h3 className="records-there">
          {view === "all" && !narrowed
            ? "All records there"
            : "What was found there"}{" "}
          {own && head && <small>{head.total.toLocaleString("en")}</small>}
        </h3>
      )}
      {byCause ? (
        <Causes
          cause={filters.cause}
          isRecordOpen={isOpen}
          selected={selected}
          changes={`${changes} ${revision} ${again}`}
          onCause={(cause) => onFilter({ cause })}
          onOpen={onOpen}
          onRecords={() =>
            onFilter({ byRecord: true, cause: "", withoutQuestions: true })
          }
          onQuestions={() =>
            onFilter({ kind: "question", byRecord: true, cause: "" })
          }
          onWithoutCheck={() => onFilter({ withoutCheck: true, cause: "" })}
          onCodeRead={readAgain}
          onChanged={readAgain}
        />
      ) : (
        <PlanList
          // Another filter begins at its top.
          key={JSON.stringify(filters)}
          listing={listing}
          unread={unread}
          filters={filters}
          selected={selected}
          search={search}
          submitted={submitted}
          onSubmitted={() => setSubmitted(null)}
          wentBack={wentBack}
          isYours={isYours}
          saidWaits={saidWaits}
          questionsOn={questionsOn}
          past={past}
          isFormOpen={!offers}
          version={head?.sectionsOf ? versionName(head.sectionsOf) : ""}
          owned={offer.owners.some(([name]) => name !== "unassigned")}
          onOpen={onOpen}
          onFollow={onFollow}
          onClose={onClose}
          onEnter={() =>
            box.current
              ?.querySelector<HTMLElement>(".architecture-detail h2")
              ?.focus()
          }
        >
          {!head && !notKept && (
            <Awaited
              what="the plan"
              rows={8}
              error={listing.error}
              onRetry={() => {
                listing.retry();
                unread?.again();
              }}
            />
          )}
          {notKept && (
            <Empty title="An earlier version of the plan">
              <p>
                What was {view === "next" ? "to be built next" : "built"} then
                is not kept. Its records are.
              </p>
              <Button onClick={() => onFilter({ ...noFilters, view: "all" })}>
                Show all records
              </Button>
            </Empty>
          )}
          {own && head?.total === 0 && (
            <Nothing
              filters={filters}
              others={head.othersQuestions}
              narrowed={narrowed}
              onClear={clear}
              onAll={() => onFilter({ ...noFilters, view: "all" })}
              offers={offers}
            />
          )}
          {own && !!head?.questions && (
            <p className="plan-list-more">
              {head.questions === 1
                ? "1 question is"
                : `${head.questions.toLocaleString("en")} questions are`}{" "}
              left out.{" "}
              <button
                type="button"
                className="text-link"
                onClick={() => onFilter({ withoutQuestions: false })}
              >
                Show {head.questions === 1 ? "it" : "them"} too
              </button>
            </p>
          )}
          {view === "attention" && own && !!head?.withoutCheck && (
            <p className="plan-list-more">
              {withoutCheck
                ? "These do not say when they are done."
                : `${head.withoutCheck.toLocaleString()} ${head.withoutCheck === 1 ? "record does" : "records do"} not say when ${head.withoutCheck === 1 ? "it is" : "they are"} done.`}{" "}
              <button
                type="button"
                className="text-link"
                onClick={() =>
                  onFilter({
                    withoutCheck: !withoutCheck,
                    withoutQuestions: false,
                  })
                }
              >
                {withoutCheck ? "Show what is wrong" : "Show them"}
              </button>
            </p>
          )}
        </PlanList>
      )}
      {selected !== undefined && (
        <button
          ref={back}
          type="button"
          className={`button ${phone ? "way-back" : "secondary"} architecture-back`}
          aria-label={
            phone ? `Back to the ${toMap ? "map" : "list"}` : undefined
          }
          onClick={leave}
        >
          {phone ? (
            `← ${toMap ? "Map" : "List"}`
          ) : (
            <>
              <span className="back-words">← Back to records</span>
              <span className="back-sign" aria-hidden="true">
                ×
              </span>
            </>
          )}
        </button>
      )}
      {selected !== undefined && (
        <Divider
          label="Width of the open record"
          widths={widths}
          width={width}
          setWidth={setWidth}
        />
      )}
      {children(line, {
        owners: offer.owners.map(([name]) => name),
        groups: offer.groups.map(([name]) => name).filter(Boolean),
        parents,
      })}
    </div>
  );
}

function Nothing({
  filters: { view },
  others,
  narrowed,
  onClear,
  onAll,
  offers,
}: {
  filters: PlanFilters;
  /** Questions of the version that wait for somebody else. */
  others: Answer["othersQuestions"];
  narrowed: boolean;
  onClear: () => void;
  onAll: () => void;
  offers: NewRecord;
}) {
  if (narrowed)
    return (
      <Empty title="No record matches these filters">
        <Button onClick={onClear}>Clear filters</Button>
      </Empty>
    );
  // The bar has the full button.
  if (view === "all") return offers && <NoRecords {...offers} />;
  const says = {
    next: [
      "Nothing is left to build",
      "Start a version, or plan more records in the open one.",
    ],
    attention: [
      "Nothing needs attention",
      "These checks find gaps; they do not prove that the plan is complete.",
    ],
    built: ["Nothing is built yet", "Link code to a record and it shows here."],
  }[view];
  return (
    <Empty title={says[0]!}>
      {view === "next" && !!others?.count && (
        <p>
          {others.count === 1
            ? `One question waits for ${forWhom(others.waitsFor ?? "somebody else")}.`
            : `${others.count.toLocaleString("en")} questions wait for others.`}
        </p>
      )}
      <p>{says[1]}</p>
      <Button onClick={onAll}>Show all records</Button>
    </Empty>
  );
}
