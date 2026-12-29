// SPDX-License-Identifier: MIT
import type { ComponentProps } from "react";
import { SaveButton } from "./SaveButton";
import { Empty } from "./ui/Empty";
import { EmptyThen, type Offers } from "./ui/EmptyThen";
import type {
  ArchitectureIndex,
  OverviewSummary,
} from "../../src/architecture/schema";
import { WhileUnread } from "./StudioAway";

/** The list these lead to is another view: the focus goes on in its filter. */
function focusList() {
  requestAnimationFrame(() =>
    document
      .querySelector<HTMLElement>(".tools [data-filter]")
      ?.focus({ preventScroll: true }),
  );
}

/** Where they stand in the list of documents. */
export const designCounts = "design-counts";

/** What the stored design holds: counts, planning categories and imports. */
export function ArchitectureViewOverview({
  index,
  summary,
  designDocumentCount,
  browse,
  setView,
  inspect,
}: {
  index: ArchitectureIndex;
  /** The overview's counts (records are not loaded with it). */
  summary: OverviewSummary | null;
  designDocumentCount: number;
  /** Lists the records of one kind. */
  browse: (kind: string) => void;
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
      <details id={designCounts} className="architecture-import-scope">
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
                    onClick={() => {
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
              onClick={() => {
                focusList();
                browse("heading");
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

/** Documents without one. */
export const NoDocuments = ({
  past,
  ...button
}: ComponentProps<typeof SaveButton> & Offers) =>
  past ? (
    <EmptyThen of="documents" onNow={past} />
  ) : (
    <Empty title="No documents yet">
      <p>
        Texts that say what the software should do are kept here. Their headings
        can become records.
      </p>
      <SaveButton look="primary" {...button}>
        Import documents
      </SaveButton>
    </Empty>
  );

/** Shown while the plan is read, and where that failed or waits. */
export function ArchitectureViewUnread({
  overviewPending,
  error,
}: {
  overviewPending: boolean;
  error: string;
}) {
  const words = (
    <div className="empty-state">
      {overviewPending ? (
        <p role="status">Loading saved architecture…</p>
      ) : error ? (
        <p>
          Architecture could not be loaded. Your saved records have not been
          replaced.
        </p>
      ) : (
        <>
          <h2>Continue your unfinished architecture work</h2>
          <p>
            Restore or discard the recovered draft above. Its fields are kept
            until you choose.
          </p>
        </>
      )}
    </div>
  );
  return overviewPending || error ? <WhileUnread>{words}</WhileUnread> : words;
}
