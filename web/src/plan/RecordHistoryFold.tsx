// SPDX-License-Identifier: MIT
// At the foot of a record: the versions it was in, and every change of it as
// the plan's history says them. In an earlier version of the plan it ends
// there.
import { useState } from "react";
import type { PlanItemDetail } from "../../../src/architecture/plan-item-reads";
import type { RecordHistory } from "../../../src/shared/plan-changes";
import { recordPath, Steps } from "../history/RecordSteps";
import { useRead } from "../home/useRead";
import { shownItemState } from "../ui/state";

export function RecordHistoryFold({
  item,
  kind,
  changes,
  version,
  past,
  you,
}: {
  item: string;
  kind: string;
  /** Changes with the plan. */
  changes: number;
  /** The version of the plan that is shown. */
  version: string;
  past: boolean;
  you: string | null;
}) {
  const [open, setOpen] = useState(false),
    upToVersion = past ? version : undefined;
  // How it stands in the versions is of today.
  const versions = useRead<PlanItemDetail>(
      open && !past
        ? `code-graph/plan-item?item=${encodeURIComponent(item)}`
        : null,
      changes,
    ),
    history = useRead<RecordHistory>(
      open ? recordPath({ id: item, upToVersion }) : null,
      changes,
    ),
    found = history.value;
  return (
    <details
      className="record-history"
      onToggle={(event) => setOpen(event.currentTarget.open)}
    >
      <summary>History</summary>
      {!past && <InVersions read={versions} kind={kind} />}
      {history.error ? (
        <p role="alert">Its changes could not be read. {history.error}</p>
      ) : !found ? (
        open && <p role="status">Reading…</p>
      ) : found.steps.length ? (
        <Steps
          key={`${changes}`}
          id={item}
          first={found}
          you={you}
          active={version}
          upToVersion={upToVersion}
        />
      ) : (
        <p>
          {found.isNotKnown
            ? "What happened to it up to this version is not known here."
            : "No change of it is known."}
        </p>
      )}
    </details>
  );
}

function InVersions({
  kind,
  read: { value, error },
}: {
  kind: string;
  read: { value: PlanItemDetail | null; error: string };
}) {
  if (error) return <p role="alert">Its versions could not be read. {error}</p>;
  if (!value?.versions.length) return null;
  const { versions, versionsTotal } = value,
    before = versionsTotal - versions.length;
  return (
    <section>
      <h3>In which versions</h3>
      <ul>
        {versions.map(({ version, title, state, reason }) => (
          <li key={version}>
            {title ?? version}{" "}
            <span>
              {shownItemState(state, kind).word}
              {reason && `: “${reason}”`}
            </span>
          </li>
        ))}
        {before > 0 && <li>and {before.toLocaleString("en")} before</li>}
      </ul>
    </section>
  );
}
