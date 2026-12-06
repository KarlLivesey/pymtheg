// SPDX-License-Identifier: MIT
import type { ArchitectureIndex } from "../../src/architecture/schema";

/** What the stored design holds: counts, planning categories and imports. */
export function ArchitectureViewOverview({
  index,
  designDocumentCount,
  kind,
  view,
  clearFilters,
  setKind,
  setView,
  inspect,
}: {
  index: ArchitectureIndex;
  designDocumentCount: number;
  kind: string;
  view: string;
  clearFilters: () => void;
  setKind: (kind: string) => void;
  setView: (view: string) => void;
  inspect: (id: string) => Promise<void>;
}) {
  const planningEntities = index.entities.filter((e) =>
    e.id.startsWith("plan:"),
  );
  const importedSections = index.entities.filter((e) => e.kind === "heading");
  const hasContracts = index.entities.some(
    (e) => e.kind === "function" || e.kind === "type",
  );
  return (
    <>
      {hasContracts && (
        <div className="architecture-summary">
          <span>
            <strong>{designDocumentCount}</strong> source documents
          </span>
          <span>
            <strong>
              {index.entities.filter((e) => e.kind === "function").length}
            </strong>{" "}
            function contracts
          </span>
          <span>
            <strong>
              {index.entities.filter((e) => e.kind === "type").length}
            </strong>{" "}
            type contracts
          </span>
          <span>
            <strong>
              {
                index.edges.filter(
                  (e) => e.binding === "missing" || e.binding === "partial",
                ).length
              }
            </strong>{" "}
            catalogue call relationships with unrecorded or partial argument
            bindings
          </span>
        </div>
      )}
      {planningEntities.length > 0 && (
        <section className="planning-overview" aria-label="Planning overview">
          <div>
            <h2>Planning overview</h2>
            <p>
              {planningEntities.length} planning{" "}
              {planningEntities.length === 1 ? "record" : "records"} alongside{" "}
              {designDocumentCount} design{" "}
              {designDocumentCount === 1 ? "document" : "documents"}. Select a
              category to see the work it describes.
            </p>
          </div>
          <div className="planning-counts">
            {(
              [
                ["requirement", "Requirements"],
                ["decision", "Decisions"],
                ["risk", "Risks"],
                ["question", "Questions"],
                ["component", "Components"],
                ["milestone", "Milestones"],
                ["test", "Tests"],
                ["evidence", "Evidence"],
                ["module", "Modules"],
                ["type", "Types"],
                ["interface", "Interfaces"],
                ["function", "Functions"],
                ["method", "Methods"],
                ["field", "Fields"],
                ["constant", "Constants"],
                ["actor", "Actors"],
                ["external-system", "External systems"],
                ["data-store", "Data stores"],
                ["event", "Events"],
              ] as const
            ).map(([id, label]) => {
              const count = planningEntities.filter(
                (e) => e.kind === id,
              ).length;
              return (
                count > 0 && (
                  <button
                    key={id}
                    aria-pressed={kind === id && view === "records"}
                    onClick={() => {
                      clearFilters();
                      setKind(id);
                      setView("records");
                    }}
                  >
                    <strong>{count}</strong>{" "}
                    {count === 1 && id !== "evidence"
                      ? label.slice(0, -1)
                      : label}
                  </button>
                )
              );
            })}
          </div>
        </section>
      )}
      {importedSections.length > 0 && (
        <section
          className="planning-overview"
          aria-label="Imported design context"
        >
          <h2>Imported design context</h2>
          <p>
            {importedSections.length} document{" "}
            {importedSections.length === 1 ? "section" : "sections"} retained,
            including requirements and decisions where recorded. These are
            imported claims, not checked native plans.
          </p>
          <div className="planning-counts">
            {importedSections.slice(0, 4).map((section) => (
              <button
                key={section.id}
                onClick={() => {
                  setView("records");
                  void inspect(section.id);
                }}
              >
                {section.name}
              </button>
            ))}
            <button
              onClick={() => {
                clearFilters();
                setKind("heading");
                setView("records");
              }}
            >
              Browse all imported sections
            </button>
          </div>
        </section>
      )}
      <details className="architecture-import-scope">
        <summary>What was retained and what can be checked?</summary>
        <p>
          All {index.documents.length} selected documents are retained in full.
          The structured view indexes supported catalogues and native planning
          records. Original text remains authoritative for fields the index does
          not understand.
        </p>
        <ul>
          {index.warnings.map((warning, i) => (
            <li key={i}>{warning}</li>
          ))}
        </ul>
      </details>
    </>
  );
}

/** Shown before any architecture is stored, or while it loads. */
export function ArchitectureViewEmpty({
  overviewPending,
  error,
  restored,
}: {
  overviewPending: boolean;
  error: string;
  restored: boolean;
}) {
  return (
    <div className="empty-state">
      {overviewPending ? (
        <p role="status">Loading saved architecture…</p>
      ) : error ? (
        <p>
          Architecture could not be loaded. Your saved records have not been
          replaced.
        </p>
      ) : restored ? (
        <>
          <h2>Continue your unfinished architecture work</h2>
          <p>
            Restore or discard the recovered draft above. Its fields are kept
            until you choose.
          </p>
        </>
      ) : (
        <>
          <h2>Start with a requirement or decision</h2>
          <p>
            Use <strong>Add planning record</strong> to describe what this
            project needs, why it matters, and how you will check it. You can
            connect it to components and add documents as the design grows. To
            write a design document first, use <strong>Add document</strong>.
          </p>
          <p>
            Already have documentation? Choose <strong>Import documents</strong>
            , then <strong>Choose a folder</strong> to preview it. You can start
            without importing anything.
          </p>
        </>
      )}
    </div>
  );
}
