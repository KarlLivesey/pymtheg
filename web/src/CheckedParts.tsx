// SPDX-License-Identifier: MIT
// What the parts of "What was checked" are made of: a heading with its rows, and
// names and places within a sentence. Of much only the first stands there.
import {
  Fragment,
  useLayoutEffect,
  useRef,
  useState,
  type ReactNode,
} from "react";
import { useAnalysisPage } from "./AnalysisList";

/** So many stand there before one asks for the rest. */
export const fewRows = 6;

/** One heading and what stands under it; nothing where there is nothing. */
export function Part<T>({
  title,
  rows,
  foot,
  isFootAlone = false,
  children,
}: {
  title: string;
  rows: readonly T[];
  foot?: ReactNode;
  /** What stands below says something also where there is no row. */
  isFootAlone?: boolean;
  children: (row: T) => ReactNode;
}) {
  if (!rows.length && !(isFootAlone && foot)) return null;
  return (
    <section aria-label={title}>
      <h3>{title}</h3>
      {rows.length > 0 && (
        <Rows
          rows={rows}
          most={fewRows}
          label={`${title}: pages`}
          className="checked-rows"
        >
          {children}
        </Rows>
      )}
      {foot}
    </section>
  );
}

/** Names, one after the other: of many the first, and all once asked for. */
export function Names({ all }: { all: readonly ReactNode[] }) {
  const [most, setMost] = useState(fewRows);
  const rest = all.length - most;
  // The button goes with its press: on to the first that it brought.
  const names = useRef<HTMLSpanElement>(null),
    came = useRef<number>(undefined);
  useLayoutEffect(() => {
    if (came.current === undefined) return;
    const first = names.current?.children[came.current];
    came.current = undefined;
    (first?.querySelector("button") ?? names.current)?.focus();
  }, [most]);
  return (
    <>
      <span ref={names} tabIndex={-1}>
        {all.slice(0, most).map((one, i) => (
          <span key={i}>
            {i > 0 && ", "}
            {one}
          </span>
        ))}
      </span>
      {rest > 0 && (
        <>
          {" and "}
          <button
            type="button"
            className="text-link"
            onClick={() => {
              came.current = most;
              setMost(most + 100);
            }}
          >
            {rest.toLocaleString("en")} more
          </button>
        </>
      )}
    </>
  );
}

/** In brackets, one after the other: no sign stands alone at the end of a line
 * or the beginning of one. */
export function Bracketed({
  all,
  more,
}: {
  all: readonly ReactNode[];
  more?: ReactNode;
}) {
  return all.map((one, i) => (
    <Fragment key={i}>
      {i > 0 && " "}
      <span className="with-its-signs">
        {i === 0 && "("}
        {one}
        {i < all.length - 1 ? "," : <>{more})</>}
      </span>
    </Fragment>
  ));
}

/** A sentence with code in backticks: there it looks like code. */
export const WithCode = ({ text }: { text: string }) =>
  text
    .split("`")
    .map((part, i) => (i % 2 ? <code key={i}>{part}</code> : part));

/** The first of them, so that what comes after stays in sight; all once asked
 * for, by pages. */
export function Rows<T>({
  rows,
  most,
  label,
  className,
  children,
}: {
  rows: readonly T[];
  most: number;
  label: string;
  className?: string;
  children: (row: T) => ReactNode;
}) {
  const [isAll, setAll] = useState(false);
  const list = useRef<HTMLUListElement>(null);
  const { page, pager, start } = useAnalysisPage({
    ...{ label, rows, pageSize: 30 },
  });
  const isCut = !isAll && rows.length > most + 1;
  return (
    <>
      {!isCut && pager}
      <ul className={className} ref={list} tabIndex={-1}>
        {(isCut ? rows.slice(0, most) : page).map((row, i) => (
          <li key={start + i}>{children(row)}</li>
        ))}
      </ul>
      {isCut && (
        <button
          type="button"
          className="text-link"
          onClick={() => {
            setAll(true);
            list.current?.focus({ preventScroll: true });
          }}
        >
          {(rows.length - most).toLocaleString("en")} more
        </button>
      )}
    </>
  );
}
