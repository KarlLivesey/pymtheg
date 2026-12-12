// SPDX-License-Identifier: MIT
import type { PlanDrift } from "../../src/architecture/plan-drift";
import { GraphReadError } from "./GraphReadError";
import { usePanelRead } from "./usePanelRead";

type Drift = PlanDrift & { titles: Record<string, string> };

/** A comparison failure must leave the selected version's records usable. */
export function VersionDrift({ reads }: { reads: number }) {
  const read = usePanelRead<Drift>("plan-versions/drift", reads);
  return (
    <section aria-labelledby="plan-drift-heading">
      <h3 id="plan-drift-heading">Drift</h3>
      {read.error ? (
        <GraphReadError
          error={read.error}
          label="Retry drift comparison"
          retry={read.retry}
        />
      ) : read.data ? (
        <DriftRows drift={read.data} />
      ) : (
        <p role="status">Comparing the plan with the code…</p>
      )}
    </section>
  );
}

function DriftRows({ drift }: { drift: Drift }) {
  const named = (id: string) => drift.titles[id] ?? id.replace(/^plan:/, "");
  return (
    <>
      <p className="muted">
        {drift.compared} planned connection
        {drift.compared === 1 ? "" : "s"} between built records compared.
      </p>
      {!drift.unplanned.length &&
      !drift.missing.length &&
      !drift.unconfirmed.length ? (
        <p>
          {drift.compared
            ? "No drift: the code and the plan connect the same records."
            : "Nothing to compare yet: drift needs planned connections between built records."}
        </p>
      ) : (
        <ul aria-label="Drift">
          {drift.unplanned.map((d) => (
            <li key={"u" + d.from + d.to}>
              Not in the plan: {named(d.from)} – {named(d.to)} (
              {d.via.map((x) => `${x.kind}: ${x.from} → ${x.to}`).join("; ")})
            </li>
          ))}
          {drift.missing.map((d) => (
            <li key={"m" + d.from + d.to}>
              Not in the code: {named(d.from)} {d.kind} {named(d.to)}
              {d.codeKinds &&
                ` (the code shows: ${d.codeKinds.join(", ") || "other links"})`}
            </li>
          ))}
          {drift.unconfirmed.map((d) => (
            <li key={"c" + d.from + d.to}>
              Cannot confirm: {named(d.from)} {d.kind} {named(d.to)} ({d.reason}
              )
            </li>
          ))}
        </ul>
      )}
    </>
  );
}
