// SPDX-License-Identifier: MIT
/** A searchable, paged record picker: each search asks Studio for one page of
 * matching records (`/api/architecture/records`), so no picker lists a whole
 * plan. The text is the caller's when `value` is given (a typed ID still
 * works), the picker's own otherwise. */
import { useEffect, useId, useState } from "react";
import { api } from "./api";
import { shownRecordId } from "./display";

export interface PickedRecord {
  id: string;
  name: string;
  kind: string;
  status: string;
  owner: string;
  document: string;
}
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
}: {
  label: string;
  scope: "plan" | "planning" | "targets";
  revision?: string | undefined;
  notInVersion?: string | undefined;
  exclude?: readonly string[];
  value?: string;
  onChange?: (text: string) => void;
  onPick: (record: PickedRecord) => void;
  placeholder?: string;
}) {
  const [own, setOwn] = useState("");
  const text = value ?? own;
  const setText = (next: string) => (onChange ? onChange(next) : setOwn(next));
  const [open, setOpen] = useState(false);
  const [page, setPage] = useState<Page | null>(null);
  const [error, setError] = useState("");
  const list = useId();
  const path = (offset: number) => {
    const p = new URLSearchParams({
      scope,
      q: text,
      offset: String(offset),
      limit: "20",
    });
    if (revision) p.set("revision", revision);
    if (notInVersion) p.set("notInVersion", notInVersion);
    for (const id of exclude) p.append("exclude", id);
    return "architecture/records?" + p.toString();
  };
  const key = path(0);
  useEffect(() => {
    if (!open) return;
    const request = new AbortController();
    api(key, undefined, request.signal)
      .then((raw) => {
        setPage(raw as Page);
        setError("");
      })
      .catch((e: unknown) => {
        if (!request.signal.aborted)
          setError(e instanceof Error ? e.message : String(e));
      });
    return () => request.abort();
  }, [key, open]);
  const more = () => {
    if (!page || page.nextOffset === null) return;
    api(path(page.nextOffset))
      .then((raw) => {
        const next = raw as Page;
        setPage({ ...next, items: [...page.items, ...next.items] });
      })
      .catch((e: unknown) =>
        setError(e instanceof Error ? e.message : String(e)),
      );
  };
  return (
    <div className="record-picker">
      <input
        className="text-input"
        aria-label={label}
        // Only while the matches are shown: a reference to no element is invalid.
        aria-controls={open && page ? list : undefined}
        value={text}
        placeholder={placeholder ?? "Search records by ID or title"}
        onFocus={() => setOpen(true)}
        onChange={(e) => {
          setText(e.target.value);
          setOpen(true);
        }}
      />
      {error && <p role="alert">{error}</p>}
      {open && page && (
        <div id={list} role="group" aria-label="Search results">
          <p className="muted">
            {page.total} {page.total === 1 ? "match" : "matches"}
          </p>
          <ul className="record-picker-results">
            {page.items.map((r) => (
              <li key={r.id}>
                <button
                  type="button"
                  className="text-link"
                  onClick={() => {
                    onPick(r);
                    setOpen(false);
                  }}
                >
                  {shownRecordId(r.id)} {r.name} ({r.kind.replaceAll("-", " ")})
                </button>
              </li>
            ))}
          </ul>
          {page.nextOffset !== null && (
            <button type="button" className="button secondary" onClick={more}>
              Show more matches
            </button>
          )}
        </div>
      )}
    </div>
  );
}
