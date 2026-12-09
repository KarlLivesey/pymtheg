// SPDX-License-Identifier: MIT
import { useEffect } from "react";
import type {
  differenceSchema,
  revisionSchema,
  ArchitectureEntity,
  ArchitectureIndex,
} from "../../src/architecture/schema";

/** Compares the shown revision with an earlier one, record by record. */
export function ArchitectureViewChanges({
  index,
  revisions,
  baseline,
  difference,
  byId,
  need,
  compareWith,
}: {
  index: ArchitectureIndex;
  revisions: import("zod").infer<typeof revisionSchema>[];
  baseline: string;
  difference: import("zod").infer<typeof differenceSchema> | null;
  byId: Map<string, ArchitectureEntity>;
  /** Looks up the records the comparison names. */
  need: (ids: Iterable<string | undefined>) => void;
  compareWith: (current: string, previous: string) => void;
}) {
  useEffect(() => {
    if (difference) need([...difference.added, ...difference.changed]);
  }, [difference, need]);
  return (
    <section className="architecture-import">
      <h2 title="Stable declared IDs keep identity through renaming.">
        Compare architecture revisions
      </h2>
      <p className="muted">
        Shows stored contracts; it cannot show that the implementation changed.
      </p>
      <label>
        Compare with
        <select
          aria-label="Compare with"
          value={baseline}
          onChange={(e) => compareWith(index.id, e.target.value)}
        >
          <option value="">Choose a previous revision</option>
          {revisions
            .filter((r) => r.id !== index.id)
            .map((r) => (
              <option key={r.id} value={r.id}>
                {r.label}
              </option>
            ))}
        </select>
      </label>
      {difference && (
        <div className="architecture-changes">
          {(["added", "changed", "removed"] as const).map((group) => (
            <section key={group}>
              <h3>
                {difference[group].length}{" "}
                {difference[group].length === 1 ? "record" : "records"} {group}
              </h3>
              {difference[group].map((id) => (
                <p key={id}>
                  {byId.get(id)?.key ?? difference.removedNames?.[id] ?? id}
                </p>
              ))}
            </section>
          ))}
          {difference.recordChanges?.map((change) => (
            <details key={change.id}>
              <summary>What changed in {change.name}</summary>
              {change.fields.map((field) => (
                <section key={field.path}>
                  <h4>{field.path}</h4>
                  <div className="architecture-conflict-columns">
                    <section>
                      <h5>Before</h5>
                      <pre>{field.before}</pre>
                    </section>
                    <section>
                      <h5>After</h5>
                      <pre>{field.after}</pre>
                    </section>
                  </div>
                  {field.truncated && (
                    <p>
                      Long value shortened. Read the retained source for the
                      complete value.
                    </p>
                  )}
                </section>
              ))}
              {change.truncated && <p>Showing the first 200 changed fields.</p>}
            </details>
          ))}
          {difference.documentChanges?.map((change) => (
            <details key={change.path}>
              <summary>Text changes: {change.path}</summary>
              <p>Changed region, from line {change.startLine}.</p>
              <div className="architecture-conflict-columns">
                <section>
                  <h4>Before</h4>
                  <pre>{change.before || "Not present"}</pre>
                </section>
                <section>
                  <h4>After</h4>
                  <pre>{change.after || "Not present"}</pre>
                </section>
              </div>
              {change.truncated && (
                <p>
                  Long changed region shortened. Both full documents remain in
                  their revisions.
                </p>
              )}
            </details>
          ))}
          <h3>Renamed contracts</h3>
          {difference.renamed.length ? (
            difference.renamed.map((r) => (
              <p key={r.id}>
                {r.before} → {r.after}
              </p>
            ))
          ) : (
            <p>No recorded renames.</p>
          )}
          <h3>Documents changed or added</h3>
          {difference.changedDocuments.map((p) => (
            <p key={p}>{p}</p>
          ))}
          <h3>Documents removed</h3>
          {difference.removedDocuments.map((p) => (
            <p key={p}>{p}</p>
          ))}
        </div>
      )}
    </section>
  );
}
