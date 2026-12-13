// SPDX-License-Identifier: MIT
import { useId } from "react";
import {
  planConnectionKinds,
  type PlanConnectionKind,
  type PlanItem,
} from "../../src/architecture/schema";
import { RecordTitle } from "./RecordTitle";
import type { EntityLookup } from "./useEntityLookup";

export function Relationship({
  decision,
  value,
  onChange,
}: {
  decision: boolean;
  value: PlanConnectionKind;
  onChange: (value: PlanConnectionKind) => void;
}) {
  const hint = useId();
  return (
    <>
      <select
        aria-label="Relationship"
        aria-describedby={decision ? hint : undefined}
        value={value}
        onChange={(event) => onChange(event.target.value as PlanConnectionKind)}
      >
        {planConnectionKinds.map((kind) => (
          <option key={kind} value={kind}>
            {kind.replaceAll("-", " ")}
          </option>
        ))}
      </select>
      {decision && (
        <p id={hint}>
          Use <strong>supports</strong> to explain a design choice without
          changing progress. With <strong>satisfies</strong>, accepting this
          decision can answer a question or take a requirement off the build
          list even when nothing has been built.
        </p>
      )}
    </>
  );
}

/** Show the draft's direct links. Only the version can judge progress,
 * including whether a target requires all its parts. */
export function DecisionImpact({
  links,
  byId,
}: {
  links: PlanItem["links"];
  byId: EntityLookup["byId"];
}) {
  const targets = [
    ...new Set(
      links
        .filter(
          (link) =>
            link.kind === "satisfies" && link.target.startsWith("plan:"),
        )
        .map((link) => link.target),
    ),
  ];
  if (!targets.length) return null;
  const questionsOnly = targets.every(
    (id) => byId.get(id)?.kind === "question",
  );
  return (
    <section className="decision-impact" aria-label="Decision impact">
      <strong>What this decision satisfies</strong>
      <ul>
        {targets.map((id) => {
          const record = byId.get(id);
          return (
            <li key={id}>
              {record ? (
                <>
                  {record.kind} ·{" "}
                  <RecordTitle record={record} identifier={id} />
                </>
              ) : (
                id
              )}
            </li>
          );
        })}
      </ul>
      {questionsOnly ? (
        <p>
          Accepting this decision can answer{" "}
          {targets.length === 1 ? "this question" : "these questions"}.
        </p>
      ) : (
        <p>
          Accepting this decision can answer linked questions and move work off
          the build list without marking it built. Use <strong>supports</strong>{" "}
          for design rationale alone.
        </p>
      )}
    </section>
  );
}
