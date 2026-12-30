// SPDX-License-Identifier: MIT
// Saves that changed no record: a named version, a document. The line opens to
// each of them, with the plan as it was then and what is different in the
// documents.
import { useState } from "react";
import type { OneSave, OtherSaves } from "../../../src/shared/plan-changes";
import { writeAddress } from "../address";
import { moment } from "../home/moment";
import {
  DifferenceWaits,
  DocumentChanges,
  useDifference,
} from "./DocumentChanges";
import { When } from "./When";

/** So many of its saves a closed line names. */
const named = 3;

export function SavesLine({
  change,
  time,
  active,
}: {
  change: OtherSaves;
  time: string;
  active: string;
}) {
  const [isOpen, setOpen] = useState(false);
  const { saves } = change,
    names = [...new Set(saves.map(({ label }) => label))].slice(0, named),
    left = saves.filter(({ label }) => !names.includes(label)).length;
  return (
    <>
      <button
        type="button"
        className="history-line is-other"
        aria-expanded={isOpen}
        onClick={() => setOpen(!isOpen)}
      >
        <span className="history-mark" aria-hidden="true">
          {isOpen ? "▾" : "▸"}
        </span>
        <span className="history-name">
          Saved: {names.join(", ")}
          {left > 0 && ` and ${left} more`}
        </span>
        <When change={change} />
      </button>
      {isOpen && (
        <ul className="history-inside history-saves">
          {saves.map((save) => (
            <li key={save.revision}>
              <Save save={save} time={time} active={active} />
            </li>
          ))}
        </ul>
      )}
    </>
  );
}

function Save({
  save,
  time,
  active,
}: {
  save: OneSave;
  time: string;
  active: string;
}) {
  const { label, at, revision, before } = save;
  const [isOpen, setOpen] = useState(false);
  return (
    <>
      <p>
        {label}{" "}
        <small className="history-when">
          <time dateTime={at}>{moment(at)}</time>
        </small>
      </p>
      <p className="change-ways">
        {revision !== active && (
          <a
            className="text-link"
            href={writeAddress({
              ...{ view: "plan", show: "list", rev: revision },
              time: time || "visit",
            })}
          >
            The plan as it was then
          </a>
        )}
        {before && (
          <button
            type="button"
            className="text-link"
            aria-expanded={isOpen}
            onClick={() => setOpen(!isOpen)}
          >
            What it changed in the documents
          </button>
        )}
      </p>
      {isOpen && before && <InDocuments revision={revision} before={before} />}
    </>
  );
}

function InDocuments({
  revision,
  before,
}: {
  revision: string;
  before: string;
}) {
  const { value, error, retry } = useDifference(revision, {
    previous: before,
  });
  if (!value) return <DifferenceWaits error={error} retry={retry} />;
  const { documents } = value;
  if (!documents.count && !documents.removed.count)
    return <p className="history-quiet">Nothing is different in them.</p>;
  return <DocumentChanges of={documents} gone="was taken out." />;
}
