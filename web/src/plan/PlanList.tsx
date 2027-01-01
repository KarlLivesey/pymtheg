// SPDX-License-Identifier: MIT
// The records of the plan, one line each. Only the lines near what is in
// view are drawn. The arrow keys go from line to line; Enter opens one.
import {
  useEffect,
  useEffectEvent,
  useLayoutEffect,
  useRef,
  useState,
  type KeyboardEvent,
  type RefObject,
} from "react";
import type { PlanListRow } from "../../../src/shared/plan-list";
import { readAddress } from "../address";
import { recordId } from "../display";
import { isPlainKey, pageStep } from "../search-keys";
import { toFilter } from "./to-filter";
import { QuestionSign } from "../questions/QuestionSign";
import { shownRecordState, waitsForYou } from "../ui/state";
import { listLines, type NamedGroup } from "./list-lines";
import type { IsYours, SaidWaits } from "./slates";
import { StateMark } from "../ui/StateMark";
import type { Unread } from "../plan-unread";
import { ReadStatus } from "../ReadStatus";
import { FromBefore } from "../ui/Awaited";
import { proseSummary, TextGist } from "../TextGist";
import { placed } from "../useScrollMemory";
import { isStateKept } from "./past-state";
import { keepPlace, placeLeft, placeShown } from "./list-place";
import {
  lineOf,
  rowAt,
  type PlanFilters,
  type PlanListing,
} from "./usePlanList";
import { useRowHeight, useRowsInView } from "./useRowsInView";
import "./plan-list.css";
import { isPhone } from "../useCompactArchitecture";

/** A line, and the record on it: when the plan changes, the record counts. */
interface Spot {
  index: number;
  id?: string | undefined;
}

export function PlanList({
  listing,
  unread,
  filters,
  selected,
  search,
  submitted,
  onSubmitted,
  wentBack,
  onOpen,
  onFollow,
  onEnter,
  onClose,
  owned,
  isYours,
  saidWaits,
  questionsOn,
  past,
  isFormOpen,
  version,
  children,
}: {
  listing: PlanListing;
  /** The plan itself could not be read again; none where that is told in
   * another place. */
  unread: Unread | null;
  filters: PlanFilters;
  /** The record that is open. */
  selected: string | undefined;
  /** The field that filters the list: Up from the first line goes there. */
  search: RefObject<HTMLInputElement | null>;
  /** Enter or Down was pressed in that field. */
  submitted: "Enter" | "ArrowDown" | null;
  onSubmitted: () => void;
  /** Whether the browser's Back or its button closed the open record;
   * asked once. */
  wentBack: () => boolean;
  onOpen: (id: string, name: string) => void;
  /** The open record goes along to the line one has moved to. */
  onFollow: (id: string, name: string) => void;
  /** Enter on the line of the open record goes into it. */
  onEnter: () => void;
  onClose: () => void;
  owned: boolean;
  /** Whether a question is one that whoever is here answers. */
  isYours: IsYours;
  saidWaits: SaidWaits;
  /** How many questions about it are for whoever looks. */
  questionsOn: (record: string) => number;
  /** An earlier version of the plan is shown. */
  past: boolean;
  /** One writes above the list. */
  isFormOpen: boolean;
  /** What the open version is called. */
  version: string;
  /** Below the lines. */
  children?: React.ReactNode;
}) {
  const list = useRef<HTMLUListElement>(null);
  const { listing: shown, own, error, retry } = listing;
  const row = (index: number) => rowAt(shown, index);
  const total = shown?.head.total ?? 0,
    sections = shown?.head.sections;
  const rowHeight = useRowHeight();
  // What one can begin with has one line, on a phone too.
  const isOneLine = (name: string | null) =>
    filters.view === "next" &&
    ["You can begin", "To decide", "Not checked"].includes(name ?? "");
  const places = listLines(total, rowHeight, sections, ({ name }) =>
    isPhone() && isOneLine(name)
      ? Math.round((rowHeight * 44) / 60)
      : rowHeight,
  );
  /** The line of the open record. */
  const opened = useRef<Spot | null>(null);
  const lineFor = ({ index, id }: Spot) => {
    const line =
      shown && id !== undefined && row(index)?.id !== id
        ? (lineOf(shown, id) ?? index)
        : index;
    return Math.min(line, Math.max(0, total - 1));
  };
  // Where the page was left when it was loaded again.
  const [left] = useState(() => placeLeft(filters));
  const settled = useRef(!left);
  // The line Tab comes to.
  const [at, setAt] = useState<Spot>({ index: left?.at ?? 0 });
  const active = lineFor(at);
  // The line follows its record, so that its neighbour is known if it goes.
  if (at.index !== active && at.id !== undefined && row(active)?.id === at.id)
    setAt({ index: active, id: at.id });
  const {
    from,
    to,
    first: firstSeen,
    reveal,
    begin,
    note,
    comeBack,
  } = useRowsInView(
    list,
    total,
    places,
    (from, to, top) => {
      if (!own) return;
      listing.see(from, to);
      // Its old place is still to be taken: no other is kept over it.
      if (!settled.current) return;
      keepPlace(filters, top, active);
    },
    // Forward: the address has the record already, the list is still there.
    () => selected === undefined && !!readAddress(location.hash)?.record,
  );
  // Scrolled away from, that line is not drawn: Tab comes to one that is seen,
  // or it would pass by them all.
  const tabStop = active >= from && active <= to ? active : firstSeen;
  const arrivePlace = useEffectEvent(() => {
    // Not from under someone who writes: it is taken once they are done.
    if (left && !settled.current && !begin(left.top)) return;
    settled.current = true;
    placeShown();
  });
  useLayoutEffect(() => {
    if (own) arrivePlace();
  }, [own, isFormOpen]);
  // The line the focus is on its way to: it may have to be read first.
  const wanted = useRef<number | null>(null);
  // Beside the list the open record follows once one rests on a line: the
  // lines passed on the way are not read.
  const resting = useRef<ReturnType<typeof setTimeout> | undefined>(undefined);
  useEffect(() => () => clearTimeout(resting.current), []);
  const follow = () => {
    clearTimeout(resting.current);
    if (selected === undefined) return;
    const index = Number(
      document.activeElement
        ?.closest("[aria-posinset]")
        ?.getAttribute("aria-posinset"),
    );
    const record = index ? row(index - 1) : undefined;
    if (!record || record.id === selected) return;
    resting.current = setTimeout(() => {
      opened.current = { index: index - 1, id: record.id };
      onFollow(record.id, record.name);
    }, 90);
  };
  const arrive = () => {
    const line =
      wanted.current !== null &&
      list.current?.querySelector<HTMLButtonElement>(
        `[aria-posinset="${wanted.current + 1}"] > button`,
      );
    if (!line) return;
    wanted.current = null;
    line.focus({ preventScroll: true });
    follow();
  };
  const go = (index: number) => {
    wanted.current = Math.min(total - 1, Math.max(0, index));
    reveal(wanted.current);
    arrive();
  };
  // The focus stays with its record while the plan changes under it; if that
  // record is gone, it goes to the one now in its place.
  const focused = useRef(false);
  const reading = useRef(shown?.head);
  useLayoutEffect(() => {
    const changed = reading.current !== shown?.head;
    reading.current = shown?.head;
    if (focused.current && document.activeElement === document.body) {
      if (changed && total) go(active);
      // Scrolled away from: it is not fetched back later.
      else focused.current = false;
    }
    arrive();
  });

  // Enter in the field may come before the lines do.
  const first = row(0);
  const answer = useEffectEvent(() => {
    onSubmitted();
    if (document.activeElement !== search.current || !first) return;
    go(0);
    if (submitted !== "Enter" || !first.exact) return;
    note();
    opened.current = { index: 0, id: first.id };
    onOpen(first.id, first.name);
  });
  const answered = !!submitted && own;
  useLayoutEffect(() => {
    if (answered) answer();
  }, [answered]);

  // Closing a record, however, gives the focus back to its line, or to the one
  // in its place; where the record had taken the place of the list, that line
  // is at the height it was.
  const away = useRef(false);
  const last = useRef<string | undefined>(undefined);
  const back = useEffectEvent(() => {
    if (!wentBack()) return;
    // Opened by an address, not by its line: its line all the same.
    const at = last.current && shown && lineOf(shown, last.current);
    const was =
      opened.current ?? (typeof at === "number" ? { index: at } : null);
    opened.current = null;
    const line = was && lineFor(was);
    if (away.current) {
      comeBack(was?.index ?? 0, line ?? 0);
      window.dispatchEvent(new Event(placed));
    }
    if (line !== null) go(line);
    // There it would open a panel, and the keyboard over the page.
    else if (isPhone())
      list.current?.closest("main")?.focus({ preventScroll: true });
    else toFilter();
  });
  useLayoutEffect(() => {
    if (selected === undefined) back();
    last.current = selected;
    away.current =
      selected !== undefined && !list.current?.getClientRects().length;
  }, [selected]);

  function key(event: KeyboardEvent) {
    if (!isPlainKey(event)) return;
    const line = (event.target as Element).closest("[aria-posinset]");
    if (!line) return;
    // Keys follow each other faster than lines are drawn: each goes on from
    // where the focus is going.
    const index =
      wanted.current ?? Number(line.getAttribute("aria-posinset")) - 1;
    const to: Record<string, number> = {
      ArrowDown: index + 1,
      ArrowUp: index - 1,
      PageDown: index + pageStep,
      PageUp: index - pageStep,
      Home: 0,
      End: total - 1,
    };
    if (event.key === "Escape" && selected !== undefined) onClose();
    else if (event.key === "Escape" || to[event.key] === -1) toFilter();
    else if (event.key in to) go(to[event.key]!);
    else return;
    event.preventDefault();
  }

  // Beside an open record a column with nothing in it gives its room.
  const read = [...(shown?.pages.values() ?? [])].flat();
  const empty = [
    ...(read.some(({ trouble, conflictOf }) => trouble || conflictOf)
      ? []
      : ["trouble"]),
    // The name above them says it, where they stand by their groups.
    ...((!sections || filters.view === "next") &&
    read.some(({ group }) => group)
      ? []
      : ["group"]),
  ].join(" ");
  const lines: React.ReactNode[] = [];
  const names = new Map(
    places.names(from, to).map((one) => [one.first, one] as const),
  );
  /** Above the first row that is drawn of it. */
  const nameAbove = (index: number) => {
    const name =
      names.get(index) ?? (index === from ? [...names.values()][0] : undefined);
    return (
      name && (
        <GroupName
          key={`group ${name.first}`}
          {...name}
          version={version}
          isOnly={!sections?.some((one) => one.name)}
          isKnown={!shown?.head.builtUnknown}
        />
      )
    );
  };
  for (let index = from; index <= to; index++) {
    const name = nameAbove(index);
    if (name) lines.push(name);
    const record = row(index);
    lines.push(
      <li
        key={record?.id ?? index}
        aria-posinset={index + 1}
        aria-setsize={total}
        style={{ top: places.topOf(index), height: places.heightOf(index) }}
        data-lines={places.heightOf(index) < rowHeight ? "1" : undefined}
      >
        {record ? (
          <button
            type="button"
            className="plan-row"
            tabIndex={index === tabStop ? 0 : -1}
            aria-current={selected === record.id ? "true" : undefined}
            onFocus={() => {
              focused.current = true;
              wanted.current = null;
              setAt({ index, id: record.id });
            }}
            onBlur={(event) => {
              if (event.relatedTarget) focused.current = false;
            }}
            onClick={() => {
              clearTimeout(resting.current);
              note();
              opened.current = { index, id: record.id };
              if (selected === record.id) return onEnter();
              onOpen(record.id, record.name);
            }}
          >
            <Line
              record={record}
              owned={owned}
              isYours={isYours}
              saidWaits={saidWaits}
              questionsOn={questionsOn}
              past={past}
              isByReason={filters.view === "attention"}
              isNext={filters.view === "next"}
            />
          </button>
        ) : (
          <span className="plan-row coming" aria-hidden="true" />
        )}
      </li>,
    );
  }
  return (
    <div className="plan-list" aria-busy={!own && !error}>
      {shown &&
        (unread || (error && !listing.current) ? (
          <FromBefore
            what="the plan"
            isOther={unread?.isOther ?? false}
            error={unread?.why ?? error}
            onRetry={() => {
              if (error) retry();
              unread?.again();
            }}
          />
        ) : (
          error && (
            <ReadStatus
              label="More of the plan could not be read."
              failure={{
                reason: error,
                retry,
                retryLabel: "Try again to read the plan",
                retryWord: "Try again",
              }}
            />
          )
        ))}
      {own && shown?.head.unread && (
        <ReadStatus
          label="What the code says of these records is not known."
          failure={{
            reason: shown.head.unread,
            retry: listing.refresh,
            retryLabel: "Try again to check the code",
            retryWord: "Try again",
          }}
        />
      )}
      <ul
        ref={list}
        role="list"
        aria-label="Design records"
        style={{ height: places.whole }}
        data-view={filters.view}
        data-plain={!sections?.length || undefined}
        data-empty={empty || undefined}
        data-old={!shown || own ? undefined : listing.typing ? "text" : "other"}
        onKeyDown={key}
      >
        {lines}
      </ul>
      {children}
    </div>
  );
}

/** The name of a group above its rows, and how far it is. */
function GroupName({
  group: { name, rows, total, done },
  top,
  height,
  version,
  isOnly,
  isKnown,
}: NamedGroup & {
  /** Whether it is known what is built, and so how far it is. */
  isKnown: boolean;
  version: string;
  /** The version has no groups. */
  isOnly: boolean;
}) {
  return (
    <li className="plan-group" style={{ top, height }}>
      <h2 className={name === null ? "quiet" : undefined}>
        {name === null ? (
          rows === 1 ? (
            `1 record is not in ${version}`
          ) : (
            `${rows.toLocaleString("en")} records are not in ${version}`
          )
        ) : (
          <>
            {name || (isOnly ? version : "No group")}{" "}
            <small>
              {isKnown &&
                done !== undefined &&
                `${done.toLocaleString("en")} of `}
              {total.toLocaleString("en")}
            </small>
          </>
        )}
      </h2>
    </li>
  );
}

function Line({
  record,
  owned,
  isYours,
  saidWaits,
  questionsOn,
  past,
  isByReason,
  isNext,
}: {
  record: PlanListRow;
  /** An earlier version of the plan is shown. */
  past: boolean;
  /** Some record has an owner: there is a column for them. */
  owned: boolean;
  isYours: IsYours;
  saidWaits: SaidWaits;
  /** How many questions about it are for whoever looks. */
  questionsOn: (record: string) => number;
  /** They stand under what is wrong with them: beside it a row has what is
   * only its own, or else its note. */
  isByReason: boolean;
  /** They stand under what is next of them. */
  isNext: boolean;
}) {
  const {
    id,
    key,
    name,
    kind,
    status,
    owner,
    group,
    trouble,
    code,
    conflictOf,
    gist,
    waitsForAnswers,
  } = record;
  const isKnown = !past || isStateKept(status, kind);
  const state = shownRecordState(
    id,
    { state: status, kind, waitsForAnswers, drift: trouble?.drift },
    isYours,
  );
  const short = (conflictOf ?? id).replace(/^plan:/, "");
  const called = id.startsWith("plan:") ? short : key;
  // What is asked about it holds it up: that is its state already.
  const isSaidToYou = state !== waitsForYou && saidWaits(recordId(id));
  // One that holds it up is its state, and stands above.
  const asked =
    isNext && state !== waitsForYou && kind !== "question" && !trouble?.waits
      ? questionsOn(recordId(id))
      : 0;
  const wrong = conflictOf ? "this ID is there more than once" : trouble?.brief;
  const note = gist && (
    <small className="plan-row-gist">
      {proseSummary(record) ? <TextGist text={gist} /> : gist}
    </small>
  );
  const others = trouble?.more ? `${trouble.more} more` : "";
  return (
    <>
      {isKnown ? (
        <StateMark state={state}>{""}</StateMark>
      ) : (
        <span className="plan-row-unknown" />
      )}
      <span className="plan-row-name" title={name}>
        <span>{name}</span>
        {called && (
          <code className="plan-row-id" title={called}>
            {called}
          </code>
        )}
        {kind !== "requirement" && kind !== "heading" && (
          <small>{kind.replaceAll("-", " ")}</small>
        )}
        {!isByReason && note}
      </span>
      <span className="plan-row-state">{isKnown && state.word}</span>
      <span className={`plan-row-trouble ${trouble?.waits ? "waits" : ""}`}>
        {isSaidToYou && (
          <span className="plan-row-said">
            <QuestionSign look="yours" isFeedback />
            {isNext ? "a remark for you" : waitsForYou.word}
          </span>
        )}{" "}
        {asked > 0 && (
          <span className="plan-row-said">
            <QuestionSign look="yours" />
            <span>
              {asked === 1 ? "1 question" : `${asked} questions`}
              <span className="plan-row-whose"> for you</span>
            </span>
          </span>
        )}{" "}
        {wrong ?? (code && <code title={code}>{code}</code>)}
        {others && (wrong ? `, ${others}` : others)}
        {isByReason && !wrong && note}
      </span>
      <span className="plan-row-group">{group}</span>
      {owned && (
        <span className="plan-row-owner">
          {owner === "unassigned" ? "" : owner}
        </span>
      )}
    </>
  );
}
