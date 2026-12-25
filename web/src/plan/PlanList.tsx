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
import { isPlainKey, pageStep } from "../search-keys";
import { drifted, shownItemState } from "../ui/state";
import { StateMark } from "../ui/StateMark";
import { ReadStatus } from "../ReadStatus";
import { proseSummary, TextGist } from "../TextGist";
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
  onFollow,
  onEnter,
  onClose,
  owned,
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
  /** The open record goes along to the line one has moved to. */
  onFollow: (id: string, name: string) => void;
  /** Enter on the line of the open record goes into it. */
  onEnter: () => void;
  onClose: () => void;
  owned: boolean;
  /** Below the lines. */
  children?: React.ReactNode;
}) {
  const list = useRef<HTMLUListElement>(null);
  const height = useRowHeight();
  const { listing: shown, current, row, error, retry } = listing;
  const total = shown?.head.total ?? 0;
  const { from, to, reveal } = useRowsInView(list, total, height, listing.see);
  /** The line of the open record. */
  const opened = useRef<number | null>(null);
  // The line Tab comes to.
  const [at, setAt] = useState(0);
  const active = Math.min(at, Math.max(0, total - 1));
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
      opened.current = index - 1;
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
  useLayoutEffect(() => arrive());

  // Enter in the field may come before the lines do.
  const first = row(0);
  const answer = useEffectEvent(() => {
    onSubmitted();
    if (document.activeElement !== search.current || !first) return;
    go(0);
    if (submitted !== "Enter" || !first.exact) return;
    opened.current = 0;
    onOpen(first.id, first.name);
  });
  const answered = !!submitted && current;
  useLayoutEffect(() => {
    if (answered) answer();
  }, [answered]);

  // Closing a record gives the focus back to its line.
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
    if (event.key === "Escape" && selected !== undefined) onClose();
    else if (event.key === "Escape" || to[event.key] === -1)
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
              clearTimeout(resting.current);
              opened.current = index;
              if (selected === record.id) return onEnter();
              onOpen(record.id, record.name);
            }}
          >
            <Line record={record} owned={owned} />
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

function Line({
  record,
  owned,
}: {
  record: PlanListRow;
  /** Some record has an owner: there is a column for them. */
  owned: boolean;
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
    conflictOf,
    gist,
  } = record;
  const plain = shownItemState(status, kind);
  const state = trouble?.drift ? drifted(plain) : plain;
  const short = (conflictOf ?? id).replace(/^plan:/, "");
  const called = id.startsWith("plan:") ? short : key;
  return (
    <>
      <StateMark state={state}>{""}</StateMark>
      {called && (
        <code className="plan-row-id" title={called}>
          {called}
        </code>
      )}
      <span className="plan-row-name" title={name}>
        {name}
        {kind !== "requirement" && kind !== "heading" && (
          <small>{kind.replaceAll("-", " ")}</small>
        )}
        {gist && (
          <small className="plan-row-gist">
            {proseSummary(record) ? <TextGist text={gist} /> : gist}
          </small>
        )}
      </span>
      <span className={`plan-row-trouble ${trouble?.waits ? "waits" : ""}`}>
        {conflictOf ? "this ID is there twice" : trouble?.brief}
        {!!trouble?.more && `, ${trouble.more} more`}
      </span>
      <span className="plan-row-group">{group}</span>
      {owned && (
        <span className="plan-row-owner">
          {owner === "unassigned" ? "" : owner}
        </span>
      )}
      <span className="plan-row-state">{state.word}</span>
    </>
  );
}
