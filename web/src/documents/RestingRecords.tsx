// SPDX-License-Identifier: MIT
// The records of the plan that rest on a document: a few by name, of more how
// many there are, which a press names, a page at a time.
import { useState } from "react";
import {
  recordsListed,
  type FolderRecords,
  type RecordsAt,
} from "../../../src/shared/code-folder";
import { few } from "../../../src/shared/project-sentence";
import { recordNames } from "../plan/RecordNames";
import type { IsYours } from "../plan/slates";
import { Paging } from "../ui/Paging";
import { usePanelRead } from "../usePanelRead";

/** Named at once. */
const atOnce = 3;

export function RestingRecords({
  path,
  records: { total, slates = [] },
  changed,
  title,
  round,
  isYours,
  onOpen,
}: {
  path: string;
  records: FolderRecords;
  /** For how many of them it changed since. */
  changed: number;
  /** What the document is called. */
  title: string;
  /** Another whenever the plan is. */
  round: number;
  isYours: IsYours;
  onOpen: (record: string) => void;
}) {
  const [isAsked, setAsked] = useState(false);
  const isFew = total <= atOnce && slates.length === total,
    isShown = isFew || isAsked;
  // The first page of them is there already.
  const [from, setFrom] = useState(0),
    page = usePanelRead<RecordsAt>(
      isAsked && from
        ? `architecture/document-records?path=${encodeURIComponent(path)}&offset=${from}`
        : "",
      round,
      "",
      path,
    ),
    { offset, items } = (from ? page.last : null) ?? {
      offset: 0,
      items: slates,
    };
  return (
    <div className="document-in-plan">
      {!isFew && (
        <button
          type="button"
          className="text-link"
          aria-expanded={isAsked}
          aria-label={`${total.toLocaleString("en")} records rest on ${title}`}
          onClick={() => setAsked(!isAsked)}
        >
          {total.toLocaleString("en")} records
        </button>
      )}
      {isShown && (
        <ul role="list" aria-label={`What rests on ${title}`}>
          {recordNames(items, isYours, onOpen)}
        </ul>
      )}
      {isShown && (
        <Paging
          {...{ offset, total }}
          shown={items.length}
          size={recordsListed}
          onAsk={setFrom}
        />
      )}
      {page.error && (
        <p role="alert">
          They could not be read. {page.error}{" "}
          <button type="button" className="text-link" onClick={page.retry}>
            Try again
          </button>
        </p>
      )}
      {changed > 0 && (
        <small title="A section that a record is connected with has changed since. “Needs attention”, in the plan, says which.">
          {few(changed, "rests on an older text", "rest on an older text")}
        </small>
      )}
    </div>
  );
}
