// SPDX-License-Identifier: MIT
// What is different in a separate branch from the plan of today: how much,
// its records by their names, and the words of its documents.
import { useEffect } from "react";
import type { PlanCompared } from "../../../src/shared/plan-compared";
import { capital, few } from "../../../src/shared/project-sentence";
import { writeAddress } from "../address";
import {
  DifferenceWaits,
  DocumentChanges,
  useDifference,
} from "./DocumentChanges";
import { Named, type One } from "./Named";

export function BranchDifference({
  branch,
  round,
  onCompared,
}: {
  branch: string;
  /** Changes with the plan. */
  round: number;
  /** Which version it was compared with, once what is different is shown. */
  onCompared: (version: string | undefined) => void;
}) {
  const { value, error, retry } = useDifference(branch, { round }),
    compared = value?.previous;
  useEffect(() => {
    onCompared(compared);
    return () => onCompared(undefined);
  }, [compared, onCompared]);
  if (!value) return <DifferenceWaits error={error} retry={retry} />;
  const { records, documents } = value,
    said = amount(value);
  if (!said) return <p>Its records and documents are those of today.</p>;
  const inBranch = ({ id, title }: One) => (
    <a
      className="text-link"
      href={writeAddress({ view: "plan", record: id, rev: branch })}
    >
      {title}
    </a>
  );
  return (
    <div className="branch-difference">
      <p>{said}</p>
      {records &&
        (
          [
            ["Only in this branch", records.added, inBranch],
            ["Different in it", records.changed, inBranch],
            ["Not in it", records.removed, undefined],
          ] as const
        ).map(
          ([name, { count, first }, nameOf]) =>
            count > 0 && (
              <section key={name}>
                <h3>{name}</h3>
                <Named
                  all={first}
                  count={count}
                  {...(nameOf ? { nameOf } : {})}
                />
              </section>
            ),
        )}
      <DocumentChanges of={documents} gone="is not in it." />
    </div>
  );
}

/** "Seven records are only in this branch and one document is new or different
 * in it."; nothing where nothing is different. */
function amount({ records, documents }: PlanCompared): string {
  const parts = (
    [
      [records?.added.count, "record", "only in this branch"],
      [records?.changed.count, "record", "different in it"],
      [records?.removed.count, "record", "not in it"],
      [documents.count, "document", "new or different in it"],
      [documents.removed.count, "document", "not in it"],
    ] as const
  ).flatMap(([n, what, where]) =>
    n ? [`${few(n, `${what} is`, `${what}s are`)} ${where}`] : [],
  );
  const last = parts.pop();
  return last
    ? `${capital(parts.length ? `${parts.join(", ")} and ${last}` : last)}.`
    : "";
}
