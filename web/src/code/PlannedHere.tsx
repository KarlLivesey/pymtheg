// SPDX-License-Identifier: MIT
import type { PlanVersionItem } from "../../../src/architecture/plan-versions-store";
import { plannedNode, type PlanOverlay } from "../code-graph-plan";
import { Button } from "../ui/Button";
import { shownItemState } from "../ui/state";
import { StateMark } from "../ui/StateMark";
import { counted } from "./tie-words";
import "./file-ties.css";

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
            <li key={id}>
              <button
                type="button"
                data-row={id}
                aria-current={id === selected || undefined}
                onClick={() => onSelect(id)}
              >
                <RecordName item={item} />
              </button>
              <Button look="quiet" bar onClick={() => onOpen(id)}>
                {parts ? counted(parts, "part") : "Parts"}
              </Button>
            </li>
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
function RecordName({ item }: { item: PlanVersionItem }) {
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
