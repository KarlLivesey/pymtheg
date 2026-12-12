// SPDX-License-Identifier: MIT
import type {
  ArchitectureIndex,
  OverviewSummary,
} from "../../src/architecture/schema";

function closeOverview(button: HTMLButtonElement) {
  const details = button.closest("details");
  if (!details) return;
  details.open = false;
  details.querySelector("summary")?.focus({ preventScroll: true });
}

/** What the stored design holds: counts, planning categories and imports. */
export function ArchitectureViewOverview({
  index,
  summary,
  designDocumentCount,
  clearFilters,
  setKind,
  setView,
  inspect,
}: {
  index: ArchitectureIndex;
  /** The overview's counts (records are not loaded with it). */
  summary: OverviewSummary | null;
  designDocumentCount: number;
  clearFilters: () => void;
  setKind: (kind: string) => void;
  setView: (view: string) => void;
  inspect: (id: string) => Promise<void>;
}) {
  const kinds = summary?.kinds ?? {};
  const planningKinds = summary?.planningKinds ?? {};
  const planningCount = Object.values(planningKinds).reduce((a, b) => a + b, 0);
  const sections = summary?.headings ?? { total: 0, first: [] };
  // Contracts are the design's own functions and types; planning records of
  // those kinds (planned code) are counted with the planning overview.
  const contracts = (kind: string) =>
    (kinds[kind] ?? 0) - (planningKinds[kind] ?? 0);
  const hasContracts = !!contracts("function") || !!contracts("type");
  return (
    <div className="architecture-overview">
      {planningCount > 0 && (
        <section aria-label="Planning overview">
          {planningCount} planning {planningCount === 1 ? "record" : "records"}{" "}
          alongside {designDocumentCount} design{" "}
          {designDocumentCount === 1 ? "document" : "documents"}.
        </section>
      )}
      <details className="architecture-import-scope">
        <summary>Design counts and imported sections</summary>
        {hasContracts && (
          <div className="architecture-summary">
            <span>
              <strong>{designDocumentCount}</strong> source documents
            </span>
            <span>
              <strong>{contracts("function")}</strong> function contracts
            </span>
            <span>
              <strong>{contracts("type")}</strong> type contracts
            </span>
            <span>
              <strong>{summary?.partialBindings ?? 0}</strong> catalogue call
              relationships with unrecorded or partial argument bindings
            </span>
          </div>
        )}
        {sections.total > 0 && (
          <section
            className="planning-overview"
            aria-label="Imported design context"
          >
            <h2>Imported design context</h2>
            <p>
              {sections.total} document{" "}
              {sections.total === 1 ? "section" : "sections"} retained: imported
              claims, not checked plans.
            </p>
            {/* The first sections as links, then one way to all of them: the
              page's main action stays the only button that stands out. */}
            <ul
              className="imported-sections"
              aria-label="First imported sections"
            >
              {sections.first.map((section) => (
                <li key={section.id}>
                  <button
                    className="text-link"
                    onClick={(event) => {
                      closeOverview(event.currentTarget);
                      setView("records");
                      void inspect(section.id);
                    }}
                  >
                    {section.name}
                  </button>
                </li>
              ))}
            </ul>
            <button
              className="button secondary"
              onClick={(event) => {
                closeOverview(event.currentTarget);
                clearFilters();
                setKind("heading");
                setView("records");
              }}
            >
              Browse all imported sections
            </button>
          </section>
        )}
        <h2>What was retained and what can be checked?</h2>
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
    </div>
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
        <p>No records or documents yet.</p>
      )}
    </div>
  );
}

/** The planning records by kind, each one click from showing those records.
 * They sit in the views' tab row, after the tabs (`ArchitectureView`). */
export function PlanningKinds({
  summary,
  kind,
  view,
  clearFilters,
  setKind,
  setView,
}: {
  summary: OverviewSummary | null;
  kind: string;
  view: string;
  clearFilters: () => void;
  setKind: (kind: string) => void;
  setView: (view: string) => void;
}) {
  const planningKinds = summary?.planningKinds ?? {};
  if (!Object.values(planningKinds).some((n) => n > 0)) return null;
  return (
    <>
      <span className="tabs-divider" aria-hidden="true" />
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
        const count = planningKinds[id] ?? 0;
        return (
          count > 0 && (
            <button
              key={id}
              className="tab-kind"
              aria-pressed={kind === id && view === "records"}
              onClick={() => {
                clearFilters();
                setKind(id);
                setView("records");
              }}
            >
              <strong>{count}</strong>{" "}
              {count === 1 && id !== "evidence" ? label.slice(0, -1) : label}
            </button>
          )
        );
      })}
    </>
  );
}
