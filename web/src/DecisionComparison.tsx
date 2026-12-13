// SPDX-License-Identifier: MIT
import { useState } from "react";
import { planItemSchema, type PlanItem } from "../../src/architecture/schema";
import { usePanelRead } from "./usePanelRead";

const fields = [
  ["title", "Title"],
  ["detail", "What and why"],
  ["acceptance", "Done when"],
] as const;

type Props = {
  item: PlanItem;
  previous: NonNullable<PlanItem["previousDecision"]>;
  canAccept: boolean;
  onAccept: () => void;
};

export function DecisionComparison(props: Props) {
  const [open, setOpen] = useState(false);
  return (
    <details
      className="decision-comparison"
      onToggle={(event) => setOpen(event.currentTarget.open)}
    >
      <summary>Compare decision wording</summary>
      {open && <Wording {...props} />}
    </details>
  );
}

/** Closing the comparison cancels the read. The earlier ID can differ
 * from the one in the editor when the decision was renamed. */
function Wording({ item, previous, canAccept, onAccept }: Props) {
  const path =
    "architecture/record?" +
    new URLSearchParams({
      revision: previous.revision,
      id: "plan:" + previous.id,
    }).toString();
  const { data, error, retry } = usePanelRead<{ data: unknown }>(
    path,
    previous.revision,
  );
  if (!data && !error) return <p role="status">Loading earlier wording…</p>;
  const old = planItemSchema.safeParse(data?.data).data;
  if (
    !old ||
    old.kind !== "decision" ||
    old.id !== previous.id ||
    old.status !== previous.status
  )
    return (
      <p role="alert">
        Could not read the earlier decision at {previous.revision.slice(0, 12)}.{" "}
        {error}{" "}
        <button className="text-link" onClick={retry}>
          Retry comparison
        </button>
      </p>
    );
  const differences = fields.filter(([key]) => old[key] !== item[key]);
  if (!differences.length)
    return (
      <p>
        The wording matches the earlier decision at{" "}
        <code>{previous.revision.slice(0, 12)}</code>.
      </p>
    );
  return (
    <section aria-label="Decision wording changes">
      <p>
        Earlier decision {old.id} · {old.status} at{" "}
        <code>{previous.revision.slice(0, 12)}</code>
      </p>
      {differences.map(([key, label]) => (
        <div key={key}>
          <h3>{label}</h3>
          <div className="decision-wording">
            <div>
              Earlier
              <pre className="diff-removed">{old[key] || <em>Empty</em>}</pre>
            </div>
            <div>
              In editor
              <pre className="diff-added">{item[key] || <em>Empty</em>}</pre>
            </div>
          </div>
        </div>
      ))}
      {canAccept ? (
        <button className="button secondary" onClick={onAccept}>
          Set status to accepted
        </button>
      ) : (
        <p>
          Save the record to confirm your changes. New wording needs a separate
          acceptance after saving.
        </p>
      )}
    </section>
  );
}
