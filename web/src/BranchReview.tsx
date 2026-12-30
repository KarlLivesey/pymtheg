// SPDX-License-Identifier: MIT
// Beside the plan of today: the other lines of it that wait for a look, those
// that were looked at, and the versions of which it is not known where they
// come from.
import type {
  branchSchema,
  overviewSchema,
} from "../../src/architecture/schema";
import { capital, few } from "../../src/shared/project-sentence";
import "./history/branch-page.css";

type Branch = import("zod").infer<typeof branchSchema>;
type Branches = import("zod").infer<typeof overviewSchema>["branches"];

export function BranchReview({
  branches: { counts, unreviewed, reviewed, unknown },
  isOnBranch,
  onOpen,
}: {
  branches: Branches;
  /** One is on the page of one of them (history/BranchPage.tsx). */
  isOnBranch: boolean;
  onOpen: (id: string) => void;
}) {
  const left = counts.unreviewed - unreviewed.length;
  return (
    <>
      {counts.unreviewed > 0 && !isOnBranch && (
        <section
          className="branch-waits"
          aria-label="Other lines of this plan that wait for a look"
        >
          <p>
            {counts.unreviewed === 1
              ? "Another line of this plan waits for a look:"
              : `${capital(few(counts.unreviewed, "", "other lines"))} of this plan wait for a look:`}
          </p>
          <Lines of={unreviewed} onOpen={onOpen} />
          {left > 0 && <p>and {few(left, "more", "more")}</p>}
        </section>
      )}
      <Fold
        said={capital(
          few(
            counts.reviewed,
            "other line of this plan was looked at",
            "other lines of this plan were looked at",
          ),
        )}
        count={counts.reviewed}
        listed={reviewed}
        onOpen={onOpen}
      >
        The plan of today was kept. One can look again, and withdraw that.
      </Fold>
      <Fold
        said={`Of ${few(counts.unknown, "earlier version", "earlier versions")} it is not known what came before`}
        count={counts.unknown}
        listed={unknown}
        onOpen={onOpen}
      >
        They may belong to this plan or to another line of it.
      </Fold>
    </>
  );
}

/** Versions beside the plan of today that ask for nothing. */
function Fold({
  said,
  count,
  listed,
  onOpen,
  children,
}: {
  said: string;
  count: number;
  /** The newest of them. */
  listed: readonly Branch[];
  onOpen: (id: string) => void;
  children: React.ReactNode;
}) {
  if (!count) return null;
  return (
    <details className="branch-fold">
      <summary>
        {said}
        {count > listed.length && ` (the newest ${listed.length} are listed)`}
      </summary>
      <p>{children}</p>
      <div>
        <Lines of={listed} onOpen={onOpen} />
      </div>
    </details>
  );
}

const Lines = ({
  of,
  onOpen,
}: {
  of: readonly Branch[];
  onOpen: (id: string) => void;
}) =>
  of.map(({ id, label }) => (
    <button
      type="button"
      className="text-link"
      key={id}
      onClick={() => onOpen(id)}
    >
      “{label}”
    </button>
  ));
