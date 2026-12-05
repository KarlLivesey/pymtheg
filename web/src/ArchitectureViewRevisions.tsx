// SPDX-License-Identifier: MIT
import { useEffect, useState } from "react";
import { useChanged } from "./useChanged";
import { api } from "./api";
import { BranchWithdrawals } from "./BranchWithdrawals";
import { acknowledgementPageSchema } from "../../src/architecture/acknowledgements";
import type { branchReview } from "../../src/architecture/branches";
import type {
  revisionSchema,
  ArchitectureIndex,
} from "../../src/architecture/schema";
import type { Detail, OpenedDocument } from "./ArchitectureViewData";

type Revision = import("zod").infer<typeof revisionSchema>;
type Branch = ReturnType<typeof branchReview>[number];
type ReviewPage = import("zod").infer<typeof acknowledgementPageSchema>;

/** Loads the review history of the branch on display. */
export function useBranchAudit(
  selectedRevision: Revision | undefined,
  displayedBranchId: string | undefined,
  setError: (message: string) => void,
) {
  const [branchAudit, setBranchAudit] = useState<ReviewPage | null>(null);
  if (useChanged([selectedRevision])) setBranchAudit(null);
  useEffect(() => {
    if (!displayedBranchId) return;
    const controller = new AbortController();
    void api(
      "architecture/review-history?revision=" +
        encodeURIComponent(displayedBranchId),
      undefined,
      controller.signal,
    )
      .then((raw) => {
        if (!controller.signal.aborted)
          setBranchAudit(acknowledgementPageSchema.parse(raw));
      })
      .catch((e) => {
        if (!controller.signal.aborted) setError(String(e));
      });
    return () => controller.abort();
  }, [selectedRevision, displayedBranchId, setError]);
  return [branchAudit, setBranchAudit] as const;
}

/**
 * The stored revision picker and its lineage, and the review of separate
 * branches that keeps the current design.
 */
export function ArchitectureViewRevisions({
  index,
  revisions,
  activeRevision,
  selectedRevision,
  branchCandidates,
  otherBranches,
  unknownHistory,
  displayedBranch,
  reviewer,
  setReviewer,
  reviewReason,
  setReviewReason,
  branchAudit,
  setBranchAudit,
  load,
  setError,
  setDetail,
  setDocument,
}: {
  index: ArchitectureIndex;
  revisions: Revision[];
  activeRevision: string;
  selectedRevision: Revision | undefined;
  branchCandidates: Branch[];
  otherBranches: Branch[];
  unknownHistory: Branch[];
  displayedBranch: Branch | undefined;
  reviewer: string;
  setReviewer: (reviewer: string) => void;
  reviewReason: string;
  setReviewReason: (reason: string) => void;
  branchAudit: ReviewPage | null;
  setBranchAudit: (page: ReviewPage | null) => void;
  load: (revision?: string) => Promise<unknown>;
  setError: (message: string) => void;
  setDetail: (detail: Detail | null) => void;
  setDocument: (document: OpenedDocument | null) => void;
}) {
  return (
    <>
      <div className="architecture-revisions">
        <label>
          Stored revision
          <select
            aria-label="Stored revision"
            value={index.id}
            onChange={(e) => {
              setDetail(null);
              setDocument(null);
              void load(e.target.value).catch((e: unknown) => {
                if (!(e instanceof Error && e.name === "AbortError"))
                  setError(String(e));
              });
            }}
          >
            {revisions.map((r) => (
              <option key={r.id} value={r.id}>
                {r.id === activeRevision
                  ? "Current · "
                  : otherBranches.some((b) => b.id === r.id)
                    ? "Separate branch · "
                    : branchCandidates.some((b) => b.id === r.id && b.reviewed)
                      ? "Reviewed branch · "
                      : unknownHistory.some((b) => b.id === r.id)
                        ? "Unknown lineage · "
                        : ""}
                {r.label}
              </option>
            ))}
          </select>
        </label>
        <div className="architecture-revision-context">
          <strong>{revisions.find((r) => r.id === index.id)?.label}</strong>
          <div>
            {index.id === activeRevision
              ? "Current saved version"
              : otherBranches.some((b) => b.id === index.id)
                ? "Separate saved branch — review before using"
                : displayedBranch?.reviewed
                  ? "Separate branch — reviewed; current design retained"
                  : unknownHistory.some((b) => b.id === index.id)
                    ? "Earlier version — lineage was not recorded"
                    : "Historical version"}{" "}
            ·{" "}
            {new Date(
              revisions.find((r) => r.id === index.id)?.created ?? "",
            ).toLocaleString()}
          </div>
          <div>Stored claims are unverified · {index.id.slice(0, 12)}</div>
          <div>
            {selectedRevision?.parentId === undefined ? (
              "Earlier history: parent was not recorded"
            ) : selectedRevision.parentId === null ? (
              "First saved version in this history"
            ) : (
              <>
                Saved after:{" "}
                {revisions.find((r) => r.id === selectedRevision.parentId)
                  ?.label ?? selectedRevision.parentId.slice(0, 12)}
              </>
            )}
          </div>
          {revisions.filter((r) => r.parentId === index.id).length > 1 && (
            <div>
              Separate branches continue from this version. Import order does
              not imply a single edit sequence.
            </div>
          )}
        </div>
      </div>
      {!!otherBranches.length && (
        <section
          className="message notice-message"
          aria-label="Branches needing review"
        >
          <h3>
            {otherBranches.length} separate saved{" "}
            {otherBranches.length === 1 ? "branch needs" : "branches need"}{" "}
            review
          </h3>
          <p>
            These versions are outside the current version's recorded history.
            Importing them did not merge their decisions into the current
            design.
          </p>
          {otherBranches.map((branch) => (
            <button
              key={branch.id}
              onClick={() =>
                void load(branch.id).catch((e) => setError(String(e)))
              }
            >
              Review {branch.label}
              {branch.lineage === "unknown" ? " (earlier lineage unknown)" : ""}
            </button>
          ))}
        </section>
      )}
      {displayedBranch && activeRevision && (
        <section
          className="message notice-message branch-review"
          aria-label="Review this branch"
        >
          <p>
            Compare this branch with the current design before acknowledging it.
            This keeps both versions; it does not merge their decisions.
          </p>
          <label>
            Reviewer (optional)
            <input
              aria-label="Branch reviewer"
              value={reviewer}
              maxLength={200}
              onChange={(e) => setReviewer(e.target.value)}
            />
          </label>
          <label>
            Review or withdrawal notes
            <textarea
              aria-label="Branch review notes"
              value={reviewReason}
              maxLength={4000}
              onChange={(e) => setReviewReason(e.target.value)}
            />
          </label>
          {!displayedBranch.reviewed && (
            <button
              className="button primary"
              onClick={() => {
                void api("architecture/review-branch", {
                  tip: displayedBranch.id,
                  active: activeRevision,
                  ...(reviewer.trim() ? { reviewer: reviewer.trim() } : {}),
                  ...(reviewReason.trim()
                    ? { reason: reviewReason.trim() }
                    : {}),
                })
                  .then(() => load(displayedBranch.id))
                  .catch((e) => setError(String(e)));
              }}
            >
              I reviewed this branch; keep the current design
            </button>
          )}
          <details>
            <summary>Review history for this branch</summary>
            <p>Reviews that haven’t been withdrawn appear first.</p>
            {!branchAudit && <p role="status">Loading review history…</p>}
            {branchAudit?.items.map((record) => (
              <article key={record.id}>
                <p>
                  {record.withdrawal ? "Withdrawn review" : "Reviewed"} ·{" "}
                  {record.reviewer || "Reviewer not recorded"} ·{" "}
                  {record.created || "Original date not recorded"}
                </p>
                <p>
                  Compared with{" "}
                  {revisions.find((revision) => revision.id === record.against)
                    ?.label ?? "unavailable saved revision"}{" "}
                  · {record.against.slice(0, 8)}
                </p>
                <p>{record.reason || "No review notes recorded."}</p>
                {record.withdrawal && (record.withdrawalCount ?? 1) > 1 ? (
                  <BranchWithdrawals
                    id={record.id}
                    count={record.withdrawalCount!}
                  />
                ) : record.withdrawal ? (
                  <p>
                    Withdrawal:{" "}
                    {record.withdrawal.reason || "No reason recorded"} ·{" "}
                    {record.withdrawal.reviewer || "Reviewer not recorded"}
                  </p>
                ) : (
                  <button
                    className="button secondary"
                    onClick={() =>
                      void api("architecture/withdraw-review", {
                        tip: record.id,
                        active: activeRevision,
                        ...(reviewer.trim()
                          ? { reviewer: reviewer.trim() }
                          : {}),
                        ...(reviewReason.trim()
                          ? { reason: reviewReason.trim() }
                          : {}),
                      })
                        .then(() => load(displayedBranch.id))
                        .catch((e) => setError(String(e)))
                    }
                  >
                    Withdraw this review
                  </button>
                )}
              </article>
            ))}
            {branchAudit?.nextOffset != null && (
              <button
                onClick={() =>
                  void api(
                    "architecture/review-history?revision=" +
                      encodeURIComponent(displayedBranch.id) +
                      "&offset=" +
                      branchAudit.nextOffset,
                  )
                    .then((raw) =>
                      setBranchAudit(acknowledgementPageSchema.parse(raw)),
                    )
                    .catch((e) => setError(String(e)))
                }
              >
                Next review page
              </button>
            )}
            {branchAudit && (
              <p>
                {branchAudit.total} retained review records · page{" "}
                {Math.floor(branchAudit.offset / 20) + 1}
              </p>
            )}
          </details>
        </section>
      )}
      {!!unknownHistory.length && (
        <details>
          <summary>
            {unknownHistory.length} earlier versions have unknown lineage
          </summary>
          <p>
            These legacy versions may belong to the same edit history. They are
            not classified as separate branches.
          </p>
          {unknownHistory.map((version) => (
            <button
              key={version.id}
              onClick={() =>
                void load(version.id).catch((e) => setError(String(e)))
              }
            >
              {version.label}
            </button>
          ))}
        </details>
      )}
    </>
  );
}
