// SPDX-License-Identifier: MIT
import type { ImplementationDraft } from "../../src/studio/implementation-draft";
import type { GraphPage } from "../../src/implementation/protocol";
import type { ImplementationDetail } from "./ImplementationGraphDetailData";

/**
 * Links the selected plan record to an observed code declaration. Saving
 * requires reviewing both sources; similar names never establish a link.
 */
export function ImplementationGraphLinkForm({
  detail,
  item,
  page,
  draft,
  linkTarget,
  note,
  selected,
  busy,
  planVersion,
  onEdit: editLink,
  onLink: link,
}: {
  detail: ImplementationDetail;
  item: GraphPage["items"][number];
  page: GraphPage;
  draft: ImplementationDraft | undefined;
  linkTarget: string;
  note: string;
  selected: string;
  busy: boolean;
  planVersion: string;
  onEdit: (
    patch: Partial<Pick<ImplementationDraft, "nodeId" | "note">>,
  ) => void;
  onLink: () => Promise<void>;
}) {
  const {
    codeSearch,
    setCodeSearch,
    codeOffset,
    setCodeOffset,
    codeChoices,
    codeNext,
    codeDetail,
    candidateOffset,
    setCandidateOffset,
    planDetail,
    reviewed,
    setReviewed,
  } = detail;
  return (
    <div className="implementation-link-form">
      <h4>Link to observed code</h4>
      <p>Review both definitions. Similar names do not establish a link.</p>
      <label>
        Search code declarations
        <input
          value={codeSearch}
          onChange={(e) => {
            setCodeSearch(e.target.value);
            setCodeOffset(0);
          }}
        />
      </label>
      <label>
        Observed declaration
        <select
          aria-label="Observed declaration"
          value={linkTarget}
          onChange={(e) => editLink({ nodeId: e.target.value })}
        >
          <option value="">Choose a declaration…</option>
          {linkTarget && !codeChoices.some((c) => c.id === linkTarget) && (
            <option value={linkTarget}>Saved selection · {linkTarget}</option>
          )}
          {codeChoices.map((c) => (
            <option key={c.id} value={c.id}>
              {c.name} · {c.file}
            </option>
          ))}
        </select>
      </label>
      <div>
        <button
          disabled={codeOffset === 0}
          onClick={() => setCodeOffset(Math.max(0, codeOffset - 20))}
        >
          Previous declarations
        </button>
        <button
          disabled={codeNext === null}
          onClick={() => setCodeOffset(codeNext!)}
        >
          More declarations
        </button>
      </div>
      {codeChoices.find((c) => c.id === linkTarget) && (
        <pre>{codeChoices.find((c) => c.id === linkTarget)!.signature}</pre>
      )}
      {codeDetail?.id === linkTarget && (
        <section aria-label="Candidate code source">
          <h4>Observed source to review</h4>
          <pre>{codeDetail.text}</pre>
          <p>
            {codeDetail.characterOffset + 1}–
            {codeDetail.characterOffset + codeDetail.text.length} of{" "}
            {codeDetail.totalCharacters} characters
          </p>
          <button
            disabled={candidateOffset === 0}
            onClick={() =>
              setCandidateOffset(Math.max(0, candidateOffset - 12000))
            }
          >
            Previous code
          </button>
          <button
            disabled={codeDetail.nextOffset === null}
            onClick={() => setCandidateOffset(codeDetail.nextOffset!)}
          >
            More code
          </button>
        </section>
      )}
      {draft &&
        (draft.planHash !== item.planHash ||
          draft.observationId !== page.observationId) && (
          <p className="message">
            The plan or observed code changed since this draft began. Your
            reason is retained; review the current source and choose a current
            declaration before saving.
          </p>
        )}
      <label>
        Reason for this link
        <textarea
          value={note}
          onChange={(e) => editLink({ note: e.target.value })}
          maxLength={2000}
          rows={3}
        />
      </label>
      <label className="implementation-review">
        <input
          type="checkbox"
          checked={reviewed}
          onChange={(e) => setReviewed(e.target.checked)}
          disabled={
            planDetail?.id !== selected || codeDetail?.id !== linkTarget
          }
        />
        I reviewed the plan and this observed source
      </label>
      <button
        className="button primary"
        disabled={
          busy ||
          !reviewed ||
          !page.linkAllowed ||
          !linkTarget ||
          planVersion !== page.activeRevision ||
          !page.observationId
        }
        onClick={() => void link()}
      >
        Save explicit link
      </button>
      {!page.linkAllowed && (
        <p>
          Choose the current plan and latest code version before saving a link.
          Historical versions remain available for comparison.
        </p>
      )}
    </div>
  );
}
