// SPDX-License-Identifier: MIT
import { useEffect, useState } from "react";
import { useChanged } from "./useChanged";
import { api } from "./api";
import { BranchWithdrawals } from "./BranchWithdrawals";
import { acknowledgementPageSchema } from "../../src/architecture/acknowledgements";
import type {
  branchSchema,
  listedRevisionSchema,
  overviewSchema,
} from "../../src/architecture/schema";
import { BranchDifference } from "./history/BranchDifference";
import { Button } from "./ui/Button";
import { SaveButton } from "./SaveButton";

type Revision = import("zod").infer<typeof listedRevisionSchema>;
type Branch = import("zod").infer<typeof branchSchema>;
type RevisionSummary = Pick<
  import("zod").infer<typeof overviewSchema>,
  "branches"
>;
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
 * The separate branches that wait for a look, the review of the one on display,
 * which keeps the current design, and the versions of unknown lineage.
 */
export function BranchReview({
  onShow,
  round,
  comparedWith,
  onCompared,
  revisions,
  activeRevision,
  revisionSummary,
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
}: {
  /** The version that was read is shown. */
  onShow: () => void;
  /** Changes with the plan: what is different is read again. */
  round: number;
  /** The version that the review was read against; none while it is read. */
  comparedWith: string | undefined;
  /** Which version what is said here was compared with; none while it is read. */
  onCompared: (version: string | undefined) => void;
  revisions: Revision[];
  activeRevision: string;
  revisionSummary: RevisionSummary;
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
}) {
  const failed = (e: unknown) => {
    if (!(e instanceof Error && e.name === "AbortError")) setError(String(e));
  };
  const open = (id: string) => void load(id).then(onShow).catch(failed),
    { counts, reviewed } = revisionSummary.branches;
  return (
    <>
      {!!revisionSummary.branches.counts.unreviewed && (
        <section
          className="message notice-message"
          aria-label="Branches needing review"
        >
          <h3>
            {revisionSummary.branches.counts.unreviewed} separate saved{" "}
            {revisionSummary.branches.counts.unreviewed === 1
              ? "branch needs"
              : "branches need"}{" "}
            review
          </h3>
          <p>
            These versions are outside the current version's recorded history.
            Importing them did not merge their decisions into the current
            design.
          </p>
          {otherBranches
            // One that is open already is below.
            .filter(({ id }) => id !== displayedBranch?.id)
            .map((branch) => (
              <Button bar key={branch.id} onClick={() => open(branch.id)}>
                Review {branch.label}
                {branch.lineage === "unknown"
                  ? " (earlier lineage unknown)"
                  : ""}
              </Button>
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
          <BranchDifference
            branch={displayedBranch.id}
            round={round}
            onCompared={onCompared}
          />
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
            <SaveButton
              look="primary"
              // What one has read is what one confirms.
              disabled={!comparedWith}
              onClick={() => {
                void api("architecture/review-branch", {
                  tip: displayedBranch.id,
                  active: comparedWith,
                  ...(reviewer.trim() ? { reviewer: reviewer.trim() } : {}),
                  ...(reviewReason.trim()
                    ? { reason: reviewReason.trim() }
                    : {}),
                })
                  .then(() => load(displayedBranch.id))
                  .catch(failed);
              }}
            >
              I reviewed this branch; keep the current design
            </SaveButton>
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
                  <SaveButton
                    disabled={!comparedWith}
                    onClick={() =>
                      void api("architecture/withdraw-review", {
                        tip: record.id,
                        active: comparedWith,
                        ...(reviewer.trim()
                          ? { reviewer: reviewer.trim() }
                          : {}),
                        ...(reviewReason.trim()
                          ? { reason: reviewReason.trim() }
                          : {}),
                      })
                        .then(() => load(displayedBranch.id))
                        .catch(failed)
                    }
                  >
                    Withdraw this review
                  </SaveButton>
                )}
              </article>
            ))}
            {branchAudit?.nextOffset != null && (
              <Button
                bar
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
                    .catch(failed)
                }
              >
                Next review page
              </Button>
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
      <Branches
        said={(n) =>
          `${n} separate ${n === 1 ? "branch was" : "branches were"} looked at`
        }
        count={counts.reviewed}
        listed={reviewed}
        onOpen={open}
      >
        The current design was kept. One can look again, and withdraw the
        review.
      </Branches>
      <Branches
        said={(n) =>
          `${n} earlier ${n === 1 ? "version has" : "versions have"} unknown lineage`
        }
        count={counts.unknown}
        listed={unknownHistory}
        onOpen={open}
      >
        These legacy versions may belong to the same edit history. They are not
        classified as separate branches.
      </Branches>
    </>
  );
}

/** Versions beside the current plan's own line that ask for nothing. */
function Branches({
  said,
  count,
  listed,
  onOpen,
  children,
}: {
  said: (count: number) => string;
  count: number;
  /** The newest of them. */
  listed: readonly Branch[];
  onOpen: (id: string) => void;
  children: React.ReactNode;
}) {
  if (!count) return null;
  return (
    <details>
      <summary>
        {said(count)}
        {count > listed.length && ` (the newest ${listed.length} are listed)`}
      </summary>
      <p>{children}</p>
      {listed.map(({ id, label }) => (
        <Button key={id} onClick={() => onOpen(id)}>
          {label}
        </Button>
      ))}
    </details>
  );
}
