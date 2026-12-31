// SPDX-License-Identifier: MIT
// The records of the plan that rest on a document: a few by name, of more how
// many there are, which a press names.
import { useState } from "react";
import type { FolderRecords } from "../../../src/shared/code-folder";
import { few } from "../../../src/shared/project-sentence";
import { recordNames } from "../plan/RecordNames";
import type { IsYours } from "../plan/slates";

/** Named at once. */
const atOnce = 3;

export function RestingRecords({
  records: { total, slates = [] },
  changed,
  title,
  isYours,
  onOpen,
}: {
  records: FolderRecords;
  /** For how many of them it changed since. */
  changed: number;
  /** What the document is called. */
  title: string;
  isYours: IsYours;
  onOpen: (record: string) => void;
}) {
  const [isAsked, setAsked] = useState(false);
  const isFew = total <= atOnce && slates.length === total,
    more = total - slates.length;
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
      {(isFew || isAsked) && (
        <ul role="list" aria-label={`What rests on ${title}`}>
          {recordNames(slates, isYours, onOpen)}
          {more > 0 && (
            <li className="document-more">
              and {more.toLocaleString("en")} more
            </li>
          )}
        </ul>
      )}
      {changed > 0 && (
        <small title="A section that a record is connected with has changed since. Attention, in the plan, says which.">
          {few(changed, "rests on an older text", "rest on an older text")}
        </small>
      )}
    </div>
  );
}
