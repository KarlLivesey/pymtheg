// SPDX-License-Identifier: MIT
// What a file and a folder of the code have in common as a page: in the middle
// what is in it, on the left who uses it, on the right what it uses. The keys
// go along the middle. On a narrow page the two sides are folded below it.
import {
  useEffect,
  useLayoutEffect,
  useRef,
  type KeyboardEvent,
  type ReactNode,
} from "react";
import type { PlanVersionItem } from "../../../src/architecture/plan-versions-store";
import { plannedNode, type PlanOverlay } from "../code-graph-plan";
import { GraphReadError } from "../GraphReadError";
import { Button } from "../ui/Button";
import { shownItemState } from "../ui/state";
import { StateMark } from "../ui/StateMark";
import { useRowKeys } from "../ui/useRowKeys";
import { useFoldedCode, usePhone } from "../useCompactArchitecture";
import { counted } from "./tie-words";
import "./file-columns.css";

export interface SideOf {
  /** Folded, this says what is in it. */
  folded: string;
  /** Nothing is in it: said in place of a list. */
  none?: string | undefined;
  list: ReactNode;
}

export function Columns({
  title,
  said,
  label,
  elsewhere,
  read,
  isEarly,
  selected,
  takesPlace,
  onSelect,
  onDraw,
  usedBy,
  uses,
  alone,
  children,
}: {
  title: string;
  /** What is in it, in a few words. */
  said: string;
  /** What the middle holds. */
  label: string;
  /** What goes with the chosen one on other pages of it. */
  elsewhere: string | undefined;
  /** The read of both sides. */
  read: { error: string; retry: () => void };
  /** The first index has not finished: no link was followed yet. */
  isEarly: boolean;
  selected: string | null;
  /** On a narrow page what is chosen stands in the place of all this. */
  takesPlace: boolean;
  onSelect: (id: string | null) => void;
  onDraw: () => void;
  /** Both once they are read. */
  usedBy: SideOf | undefined;
  uses: SideOf | undefined;
  /** Said in one line where neither side has anything. */
  alone: string;
  /** The lists of the middle. */
  children: ReactNode;
}) {
  const inside = useRef<HTMLElement>(null);
  const keys = useRowKeys(inside, {
    open: selected,
    onSelect,
    onLeave: () => {},
    follows: true,
  });
  // One comes to a row by the search or a link: it is in sight.
  const isRead = !!usedBy;
  useEffect(() => {
    inside.current
      ?.querySelector("[aria-current]")
      ?.scrollIntoView({ block: "nearest" });
  }, [selected, isRead]);
  // The way back from what was chosen went with it: the focus goes to its row.
  const last = useRef(selected);
  useLayoutEffect(() => {
    const was = last.current;
    last.current = selected;
    if (selected === null && was && document.activeElement === document.body)
      inside.current
        ?.querySelector<HTMLElement>(`[data-row="${CSS.escape(was)}"]`)
        ?.focus();
  }, [selected]);
  const isKnown = isRead && !isEarly;
  const isNarrow = useFoldedCode();
  const onPhone = usePhone();
  const isAlone = isKnown && isNarrow && !!usedBy?.none && !!uses?.none;
  return (
    <div className="file-columns" data-chosen={takesPlace ? "" : undefined}>
      <header>
        <h2>{title}</h2>
        <p>{said}</p>
        {/* On a phone only what is chosen is drawn, with what goes with it. */}
        {(!onPhone || selected !== null) && (
          <Button bar onClick={onDraw}>
            Draw it
          </Button>
        )}
      </header>
      {(read.error || !isKnown) && (
        <div className="file-columns-state">
          <GraphReadError
            error={read.error}
            label="Read again what goes with it"
            retry={read.retry}
          />
          {!isRead && !read.error && (
            <p role="status" className="muted">
              Reading what goes with it…
            </p>
          )}
          {isEarly && (
            <p className="muted">
              The code was not read whole yet, so no link was followed.
            </p>
          )}
        </div>
      )}
      {!isAlone && (
        <Side label="Uses this" side={isKnown ? usedBy : undefined} />
      )}
      <section
        ref={inside}
        className="file-inside"
        aria-label={label}
        onKeyDown={keys.onKeyDown}
        onFocus={keys.onFocus}
      >
        <div className="inside-head">
          <h3>{label}</h3>
          {/* In the heading's line: no row moves by what stands here. */}
          <p
            className={selected === null ? "inside-hint" : undefined}
            title={elsewhere}
          >
            {selected !== null
              ? elsewhere
              : isNarrow
                ? null
                : "Choose one to see more"}
          </p>
        </div>
        {children}
      </section>
      {isAlone ? (
        <p className="file-ties muted">{alone}</p>
      ) : (
        <Side label="It uses" side={isKnown ? uses : undefined} />
      )}
    </div>
  );
}

function Side({ label, side }: { label: string; side: SideOf | undefined }) {
  const isNarrow = useFoldedCode();
  return (
    <section className="file-ties" aria-label={label}>
      {!isNarrow || !side ? (
        <>
          <h3>{label}</h3>
          {side?.list}
          {side?.none && <p className="muted">{side.none}</p>}
        </>
      ) : side.none ? (
        <p className="muted">{side.none}</p>
      ) : (
        <details>
          <summary>
            <h3>{side.folded}</h3>
          </summary>
          {side.list}
        </details>
      )}
    </section>
  );
}

/** One thing in the middle. */
export function Row({
  id,
  selected,
  onSelect,
  onEnter,
  depth = 0,
  title,
  name,
  note,
  isFile = false,
  goes,
  children,
  beside,
}: {
  id: string;
  selected: string | null;
  onSelect: (id: string) => void;
  /** Goes into it: Enter, a double click, or a tap where there is no room to
   * show it beside the list. */
  onEnter?: ((id: string) => void) | undefined;
  depth?: number;
  title?: string | undefined;
  name?: string;
  /** Beside its name: what gives way first where there is no room. */
  note?: string;
  /** The file itself, which has no name of its own. */
  isFile?: boolean;
  /** How it goes with the chosen one, in the line of its name: a row stays
   * where it is and as high as it is, whatever is chosen. */
  goes?: string | undefined;
  /** Below its name. */
  children: ReactNode;
  /** A button of its own at the end of the row. */
  beside?: ReactNode;
}) {
  const isNarrow = useFoldedCode();
  const enter = onEnter && (() => onEnter(id));
  return (
    <li style={{ "--depth": depth } as React.CSSProperties}>
      <button
        type="button"
        data-row={id}
        aria-current={id === selected || undefined}
        // The whole name first: a narrow column cuts it off.
        title={[name, title].filter(Boolean).join("\n\n") || undefined}
        onClick={isNarrow && enter ? enter : () => onSelect(id)}
        onDoubleClick={enter}
        onKeyDown={
          enter &&
          ((event: KeyboardEvent) => {
            if (event.key !== "Enter") return;
            event.preventDefault();
            enter();
          })
        }
      >
        {name && (
          <span className="inside-line">
            <span className={isFile ? "inside-file" : "inside-name"}>
              {name}
            </span>{" "}
            <small className="inside-note">{note}</small>{" "}
            {goes && <small className="inside-goes">{goes}</small>}
          </span>
        )}
        {children}
      </button>
      {beside}
    </li>
  );
}

/** What is planned here and has no code yet. */
export function PlannedHere({
  overlay,
  selected,
  onSelect,
  onOpen,
}: {
  overlay: PlanOverlay | null;
  selected: string | null;
  onSelect: (id: string) => void;
  /** Goes into a record, to its parts. */
  onOpen: (id: string) => void;
}) {
  if (!overlay?.planned.length) return null;
  return (
    <>
      <h3>Planned here</h3>
      <ul role="list">
        {overlay.planned.map((item) => {
          const id = plannedNode(item),
            parts = overlay.parts.get(id);
          return (
            <Row
              key={id}
              id={id}
              selected={selected}
              onSelect={onSelect}
              beside={
                <Button look="quiet" bar onClick={() => onOpen(id)}>
                  {parts ? counted(parts, "part") : "Parts"}
                </Button>
              }
            >
              <RecordName item={item} />
            </Row>
          );
        })}
      </ul>
      {overlay.plannedTotal > overlay.planned.length && (
        <p className="inside-more">
          and{" "}
          {(overlay.plannedTotal - overlay.planned.length).toLocaleString("en")}{" "}
          more planned here
        </p>
      )}
    </>
  );
}

/** A record with the mark of how far it is; the mark's word is read aloud. */
export function RecordName({ item }: { item: PlanVersionItem }) {
  const state = shownItemState(item.state, item.kind);
  return (
    <span className="inside-record">
      <StateMark state={state}>
        <span className="inside-title">{item.title || item.item}</span>
        <span className="sr-only">, {state.word}</span>
      </StateMark>
    </span>
  );
}

/** What stands in a side without a file of its own. */
export function Beside({
  title,
  children,
}: {
  title: string;
  children?: ReactNode;
}) {
  return (
    <div className="tie-file tie-beside">
      <h4>{title}</h4>
      {children}
    </div>
  );
}
