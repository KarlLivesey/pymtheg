// SPDX-License-Identifier: MIT
/** A searchable, paged record picker: each search asks Studio for one page of
 * matching records (`/api/architecture/records`), so no picker lists a whole
 * plan. The text is the caller's when `value` is given (a typed ID still
 * works), the picker's own otherwise. */
import { useEffect, useId, useLayoutEffect, useRef, useState } from "react";
import { api } from "./api";
import { shownRecordId } from "./display";
import { useFocusOnRemoval } from "./useFocusOnRemoval";
import type {
  PickerRecord,
  PickerScope,
} from "../../src/studio/service-record-picker";

export type PickedRecord = PickerRecord;
export type MatchAction = "first" | "open" | null;
interface Page {
  items: PickedRecord[];
  total: number;
  nextOffset: number | null;
}

export function RecordPicker({
  label,
  scope,
  revision,
  notInVersion,
  exclude = [],
  value,
  onChange,
  onPick,
  placeholder,
  autoFocus = false,
  requireQuery = false,
  exactFirst = false,
  planningChanges,
  action = null,
  hasOthers = false,
  staysOpen = false,
}: {
  label: string;
  scope: PickerScope;
  revision?: string | undefined;
  notInVersion?: string | undefined;
  exclude?: readonly string[];
  value?: string;
  onChange?: (text: string) => void;
  onPick: (record: PickedRecord) => void;
  placeholder?: string;
  autoFocus?: boolean;
  requireQuery?: boolean;
  exactFirst?: boolean;
  planningChanges?: number;
  action?: MatchAction;
  /** Something else is found by the same words, below: that no record is, is
   * not said then. */
  hasOthers?: boolean;
  /** What was chosen may be refused, and be chosen again. */
  staysOpen?: boolean;
}) {
  const [own, setOwn] = useState("");
  const text = value ?? own;
  const setText = (next: string) => (onChange ? onChange(next) : setOwn(next));
  const [state, setState] = useState<"closed" | "typing" | "open">("closed");
  const showing = state !== "closed" && (!requireQuery || !!text.trim());
  // Each keystroke replaces the old list immediately. Wait for a pause
  // before reading the new one, unless Enter or Down asks for it now.
  if (state === "typing" && action) setState("open");
  useEffect(() => {
    if (state !== "typing" || !showing) return;
    const timer = setTimeout(() => setState("open"), 200);
    return () => clearTimeout(timer);
  }, [state, showing, text]);
  const list = useId();
  const input = useRef<HTMLInputElement>(null);
  const params = new URLSearchParams({ scope, q: text, limit: "20" });
  if (exactFirst) params.set("exactFirst", "1");
  if (revision) params.set("revision", revision);
  if (notInVersion) params.set("notInVersion", notInVersion);
  for (const id of exclude) params.append("exclude", id);
  const search = "architecture/records?" + params.toString();
  return (
    <div className="record-picker">
      <input
        ref={input}
        className="text-input"
        autoFocus={autoFocus}
        aria-label={label}
        // Only while the matches are shown: a reference to no element is invalid.
        aria-controls={showing ? list : undefined}
        value={text}
        placeholder={placeholder ?? "Search records by ID or title"}
        onFocus={() => setState("open")}
        onChange={(e) => {
          setText(e.target.value);
          setState(e.target.value ? "typing" : "open");
        }}
      />
      {showing && (
        <Matches
          key={`${planningChanges}:${search}`}
          focusTarget={planningChanges === undefined ? undefined : input}
          waiting={state === "typing"}
          list={list}
          search={search}
          action={action}
          hasOthers={hasOthers}
          onPick={(record) => {
            onPick(record);
            if (!staysOpen) setState("closed");
          }}
        />
      )}
    </div>
  );
}

/** A new query or plan starts at the first page. Offsets from the old
 * plan can skip matches or show a record twice. */
function Matches({
  waiting,
  list,
  focusTarget,
  search,
  action,
  hasOthers,
  onPick,
}: {
  waiting: boolean;
  list: string;
  focusTarget: React.RefObject<HTMLInputElement | null> | undefined;
  search: string;
  action: MatchAction;
  hasOthers: boolean;
  onPick: (record: PickedRecord) => void;
}) {
  const [page, setPage] = useState<(Page & { start: number }) | null>(null);
  const [offset, setOffset] = useState<number | null>(0);
  const [error, setError] = useState("");
  const results = useRef<HTMLDivElement>(null);
  const focusOnRemoval = useFocusOnRemoval(focusTarget, results);
  const firstNew = useRef<HTMLButtonElement>(null);
  const more = useRef<HTMLButtonElement>(null);
  // Enter or Down can precede the first reply. The search clears the
  // action when its input changes or loses focus.
  useLayoutEffect(() => {
    if (!action || !page) return;
    const first = results.current?.querySelector("li button");
    if (!(first instanceof HTMLButtonElement)) return;
    if (action === "open" && (page.total === 1 || page.items[0]?.exact))
      first.click();
    else first.focus();
  }, [action, page]);
  useLayoutEffect(() => {
    if (offset !== null || document.activeElement !== results.current) return;
    (error ? more.current : firstNew.current)?.focus();
  }, [offset, error]);
  useEffect(() => {
    if (waiting || offset === null) return;
    const request = new AbortController();
    api(search + "&offset=" + offset, undefined, request.signal)
      .then((raw) => {
        if (request.signal.aborted) return;
        const next = raw as Page;
        setPage((old) => ({
          ...next,
          start: old?.items.length ?? 0,
          items: old ? [...old.items, ...next.items] : next.items,
        }));
        setOffset(null);
      })
      .catch((e: unknown) => {
        if (request.signal.aborted) return;
        setError(e instanceof Error ? e.message : String(e));
        setOffset(null);
      });
    return () => request.abort();
  }, [search, offset, waiting]);
  const next = page ? page.nextOffset : 0;
  return (
    <div
      id={list}
      ref={focusOnRemoval}
      tabIndex={-1}
      role="group"
      aria-label="Search results"
      aria-busy={offset !== null}
    >
      {error && <p role="alert">{error}</p>}
      {page && (
        <>
          {(page.total > 0 || !hasOthers) && (
            <p className="muted">
              {page.total} {page.total === 1 ? "match" : "matches"}
            </p>
          )}
          <ul className="record-picker-results">
            {page.items.map((r, index) => (
              <li key={r.id}>
                <button
                  ref={index === page.start ? firstNew : undefined}
                  type="button"
                  className="text-link"
                  onClick={() => onPick(r)}
                >
                  {shownRecordId(r.id)} {r.name} ({r.kind.replaceAll("-", " ")})
                </button>
              </li>
            ))}
          </ul>
        </>
      )}
      {next !== null && (
        <button
          ref={more}
          type="button"
          className="button secondary"
          disabled={offset !== null}
          onClick={() => {
            // Keep focus inside the picker while the button is disabled.
            results.current?.focus({ preventScroll: true });
            setError("");
            setOffset(next);
          }}
        >
          {offset !== null
            ? "Loading…"
            : page
              ? "Show more matches"
              : "Retry search"}
        </button>
      )}
    </div>
  );
}
