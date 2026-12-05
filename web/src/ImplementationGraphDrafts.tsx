// SPDX-License-Identifier: MIT
import type { ImplementationDraft } from "../../src/studio/implementation-draft";

/** Lists unfinished link drafts so each can be resumed or discarded. */
export function ImplementationGraphDrafts({
  drafts,
  recoverySaved,
  onResume,
  onDiscard,
}: {
  drafts: ImplementationDraft[];
  recoverySaved: boolean;
  onResume: (planId: string) => void;
  onDiscard: (planId: string) => void;
}) {
  return (
    <section className="message" aria-label="Unfinished implementation links">
      <h3>Unfinished links</h3>
      <p role="status">
        {recoverySaved
          ? "Link drafts saved locally."
          : "Saving link drafts locally…"}{" "}
        Review source again before saving a link.
      </p>
      {drafts.map((saved) => (
        <div key={saved.planId}>
          <button className="text-link" onClick={() => onResume(saved.planId)}>
            Resume link: {saved.planName}
          </button>
          <button className="text-link" onClick={() => onDiscard(saved.planId)}>
            Discard link draft: {saved.planName}
          </button>
        </div>
      ))}
    </section>
  );
}
