// SPDX-License-Identifier: MIT
import type {
  branchSchema,
  overviewSchema,
} from "../../src/architecture/schema";
import { Button } from "./ui/Button";

type Branch = import("zod").infer<typeof branchSchema>;
type RevisionSummary = Pick<
  import("zod").infer<typeof overviewSchema>,
  "branches"
>;

/**
 * The separate branches that wait for a look, and the versions of unknown
 * lineage. The one on display has a page of its own (history/BranchPage.tsx).
 */
export function BranchReview({
  onShow,
  revisionSummary,
  otherBranches,
  unknownHistory,
  displayedBranch,
  load,
  setError,
}: {
  /** The version that was read is shown. */
  onShow: () => void;
  revisionSummary: RevisionSummary;
  otherBranches: Branch[];
  unknownHistory: Branch[];
  displayedBranch: Branch | undefined;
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
      {!!revisionSummary.branches.counts.unreviewed && !displayedBranch && (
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
          {otherBranches.map((branch) => (
            <Button bar key={branch.id} onClick={() => open(branch.id)}>
              Review {branch.label}
              {branch.lineage === "unknown" ? " (earlier lineage unknown)" : ""}
            </Button>
          ))}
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
