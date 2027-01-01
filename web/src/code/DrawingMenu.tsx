// SPDX-License-Identifier: MIT
// What a drawing of the code shows: which links, what of the plan and of
// which version, and from what index.
import { howFar } from "../../../src/shared/version-progress";
import { useRef } from "react";
import { KIND_GROUPS, short } from "../CodeGraphCanvas";
import type { PlanStatus } from "../code-graph-plan";
import { PlanVersionPicker } from "../PlanVersionPicker";
import type { useGraphLevel } from "../useGraphLevel";
import { Popover } from "../ui/Popover";

export interface Shown {
  /** Kinds of links, by the ID of their group. */
  kinds: ReadonlySet<string>;
  /** How many links lead nowhere known, or into a library. */
  showOpen: boolean;
  showPlan: boolean;
  /** What is not planned steps back. */
  planOnly: boolean;
}
export const allShown: Shown = {
  kinds: new Set(KIND_GROUPS.map(({ id }) => id)),
  showOpen: true,
  showPlan: true,
  planOnly: false,
};

export function DrawingMenu({
  shown: { kinds, showOpen, showPlan, planOnly },
  onShow,
  plan,
  isReading,
  drawnOfPlan,
  version,
  onVersion,
  status,
  firstProblem,
  onProblem,
}: {
  shown: Shown;
  onShow: (part: Partial<Shown>) => void;
  plan: PlanStatus | null;
  /** The plan of this level is still read. */
  isReading: boolean;
  /** How many of its planned items are drawn. */
  drawnOfPlan: number | undefined;
  /** The version it is of. */
  version: string | undefined;
  onVersion: (id: string) => void;
  status: ReturnType<typeof useGraphLevel>["status"];
  /** The first file that could not be read whole. */
  firstProblem: string | undefined;
  onProblem: (path: string) => void;
}) {
  const versionSelect = useRef<HTMLSelectElement>(null);
  return (
    <Popover label="Show" name="What the map shows">
      <div className="code-graph-legend" role="group" aria-label="Link kinds">
        {KIND_GROUPS.map((g) => (
          <label key={g.id} className={`kind-${g.id}`}>
            <input
              type="checkbox"
              checked={kinds.has(g.id)}
              onChange={() => {
                const next = new Set(kinds);
                if (!next.delete(g.id)) next.add(g.id);
                onShow({ kinds: next });
              }}
            />
            <span className="swatch" /> {g.label}
          </label>
        ))}
        <span className="all-of-key">
          <span className="swatch" /> all of several targets
        </span>
        {plan?.version && showPlan && (
          <span className="planned-key">
            <span className="swatch" /> planned connection
          </span>
        )}
        <label>
          <input
            type="checkbox"
            checked={showOpen}
            onChange={() => onShow({ showOpen: !showOpen })}
          />{" "}
          Show unresolved and library-only counts
        </label>
        {isReading && (
          <span className="muted" role="status">
            Reading the plan…
          </span>
        )}
        {plan?.version && (
          <>
            <label>
              <input
                type="checkbox"
                checked={showPlan}
                onChange={() => onShow({ showPlan: !showPlan })}
              />{" "}
              Plan {plan.version.title || plan.version.id}:{" "}
              {howFar(plan.version.progress).done} of{" "}
              {howFar(plan.version.progress).total} done
            </label>
            <label>
              <input
                type="checkbox"
                checked={planOnly}
                disabled={!showPlan}
                onChange={() => onShow({ planOnly: !planOnly })}
              />{" "}
              Only planned code
            </label>
            {drawnOfPlan !== undefined && plan.plannedTotal > drawnOfPlan && (
              <span role="status">
                Showing the first {drawnOfPlan} of {plan.plannedTotal} planned
                nodes at this level.
              </span>
            )}
            {plan.versions.length > 1 && version && (
              <PlanVersionPicker
                label="As of"
                plan={plan}
                selected={version}
                select={versionSelect}
                onChoose={onVersion}
              />
            )}
          </>
        )}
        {status?.counts && (
          <p className="muted">
            {short(status.counts.files)} files · {short(status.counts.symbols)}{" "}
            declarations · {short(status.counts.links)} links{" "}
            {status.syntaxOnly
              ? "(from syntax only: the first index has not finished, so links have no targets yet)"
              : "(from the last index)"}
          </p>
        )}
        {firstProblem && (
          <button
            type="button"
            className="text-link"
            title={firstProblem}
            aria-description={firstProblem}
            onClick={() => onProblem(firstProblem)}
          >
            Open first indexing problem
          </button>
        )}
      </div>
    </Popover>
  );
}
