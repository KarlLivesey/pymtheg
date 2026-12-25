// SPDX-License-Identifier: MIT
// The records of the plan, one line each. Only the lines near what is in
// view are drawn. The arrow keys go from line to line; Enter opens one.
import {
  useEffectEvent,
  useLayoutEffect,
  useRef,
  useState,
  type KeyboardEvent,
  type RefObject,
} from "react";
import type { PlanListRow } from "../../../src/shared/plan-list";
import { isPlainKey, pageStep } from "../search-keys";
import { shownItemState } from "../ui/state";
import { StateMark } from "../ui/StateMark";
import { ReadStatus } from "../ReadStatus";
import type { PlanListing } from "./usePlanList";
import { useRowHeight, useRowsInView } from "./useRowsInView";
import "./plan-list.css";

export function PlanList({
  listing,
  selected,
  search,
  submitted,
  onSubmitted,
  wentBack,
  onOpen,
  children,
}: {
  listing: PlanListing;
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
  /** Below the lines. */
  children?: React.ReactNode;
}) {
  const list = useRef<HTMLUListElement>(null);
  const height = useRowHeight();
  const { listing: shown, current, row, error, retry } = listing;
  const total = shown?.head.total ?? 0;
  const { from, to, reveal } = useRowsInView(list, total, height, listing.see);
  // The line Tab comes to, and the one the focus is on its way to.
  const [at, setAt] = useState(0);
  const [wanted, setWanted] = useState<number | null>(null);
  const active = Math.min(at, Math.max(0, total - 1));
  const go = (index: number) => {
    const next = Math.min(total - 1, Math.max(0, index));
    setAt(next);
    setWanted(next);
    reveal(next);
  };
  const lineAt = (index: number) =>
    list.current?.querySelector<HTMLButtonElement>(
      `[aria-posinset="${index + 1}"] > button`,
    );
  // Runs as lines are drawn: the one wanted may have to be read first.
  useLayoutEffect(() => {
    if (wanted === null) return;
    const line = lineAt(wanted);
    if (!line) return;
    line.focus({ preventScroll: true });
    setWanted(null);
  });

  // Enter in the field may come before the lines do.
  const open = useEffectEvent(onOpen);
  const done = useEffectEvent(onSubmitted);
  const first = row(0);
  useLayoutEffect(() => {
    if (!submitted || !current) return;
    done();
    if (document.activeElement !== search.current || !first) return;
    go(0);
    if (submitted === "Enter" && first.exact) open(first.id, first.name);
    // eslint-disable-next-line react-hooks/exhaustive-deps -- once an answer
  }, [submitted, current, first]);

  // Closing a record gives the focus back to its line.
  const opened = useRef<number | null>(null);
  const back = useEffectEvent(() => {
    if (!wentBack()) return;
    if (opened.current === null) search.current?.focus();
    else go(opened.current);
  });
  useLayoutEffect(() => {
    if (selected === undefined) back();
  }, [selected]);

  function key(event: KeyboardEvent) {
    if (!isPlainKey(event)) return;
    const line = (event.target as Element).closest("[aria-posinset]");
    if (!line) return;
    const index = Number(line.getAttribute("aria-posinset")) - 1;
    const to: Record<string, number> = {
      ArrowDown: index + 1,
      ArrowUp: index - 1,
      PageDown: index + pageStep,
      PageUp: index - pageStep,
      Home: 0,
      End: total - 1,
    };
    if (event.key === "Escape" || to[event.key] === -1)
      search.current?.focus();
    else if (event.key in to) go(to[event.key]!);
    else return;
    event.preventDefault();
  }

  const lines: React.ReactNode[] = [];
  for (let index = from; index <= to; index++) {
    const record = row(index);
    lines.push(
      <li
        key={index}
        aria-posinset={index + 1}
        aria-setsize={total}
        style={{ top: index * height, height }}
      >
        {record ? (
          <button
            type="button"
            className="plan-row"
            tabIndex={index === active ? 0 : -1}
            aria-current={selected === record.id ? "true" : undefined}
            onFocus={() => setAt(index)}
            onClick={() => {
              opened.current = index;
              onOpen(record.id, record.name);
            }}
          >
            <Line record={record} />
          </button>
        ) : (
          <span className="plan-row coming" aria-hidden="true" />
        )}
      </li>,
    );
  }
  return (
    <div className="plan-list" aria-busy={!current && !error}>
      <ul
        ref={list}
        role="list"
        aria-label="Design records"
        style={{ height: total * height }}
        data-old={shown && !current ? "" : undefined}
        onKeyDown={key}
      >
        {lines}
      </ul>
      {error && (
        <ReadStatus
          label={
            current
              ? "Couldn’t load more design records."
              : "Couldn’t load design records."
          }
          failure={{
            reason: error,
            retry,
            retryLabel: "Retry loading records",
          }}
        />
      )}
      {children}
    </div>
  );
}

function Line({ record }: { record: PlanListRow }) {
  const { id, name, kind, status, owner, group, trouble, conflictOf } = record;
  const state = shownItemState(status, kind);
  const short = (conflictOf ?? id).replace(/^plan:/, "");
  const planned = id.startsWith("plan:");
  return (
    <>
      <StateMark state={state}>{""}</StateMark>
      {planned && (
        <code className="plan-row-id" title={short}>
          {short}
        </code>
      )}
      <span className="plan-row-name" title={name}>
        {name}
        {kind !== "requirement" && <small>{kind.replaceAll("-", " ")}</small>}
      </span>
      {(trouble || conflictOf) && (
        <span className={`plan-row-trouble ${trouble?.waits ? "waits" : ""}`}>
          {conflictOf ? "this ID is there twice" : trouble!.brief}
          {!!trouble?.more && ` +${trouble.more}`}
        </span>
      )}
      {group && <span className="plan-row-group">{group}</span>}
      {owner && owner !== "unassigned" && (
        <span className="plan-row-owner">{owner}</span>
      )}
      <span className="plan-row-state">{state.word}</span>
    </>
  );
}
