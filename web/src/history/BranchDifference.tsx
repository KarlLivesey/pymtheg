// SPDX-License-Identifier: MIT
// What is different in a separate branch from the plan of today: its records by
// their names, and the words of its documents.
import { useEffect } from "react";
import type { ArchitectureEntity } from "../../../src/architecture/schema";
import { writeAddress } from "../address";
import {
  DifferenceWaits,
  DocumentChanges,
  useDifference,
} from "./DocumentChanges";

export function BranchDifference({
  branch,
  active,
  byId,
  need,
}: {
  branch: string;
  active: string;
  /** The records of the branch that were looked up. */
  byId: Map<string, ArchitectureEntity>;
  need: (ids: Iterable<string | undefined>) => void;
}) {
  const { value, error, retry } = useDifference(branch, active);
  useEffect(() => {
    if (value) need(value.added);
  }, [value, need]);
  if (!value) return <DifferenceWaits error={error} retry={retry} />;
  const { added, changed, removed, removedNames, recordChanges } = value,
    names = new Map(recordChanges?.map(({ id, name }) => [id, name]));
  const inBranch = (id: string) => (
    <a
      className="text-link"
      href={writeAddress({ view: "plan", record: id, rev: branch })}
    >
      {names.get(id) ?? byId.get(id)?.key ?? id}
    </a>
  );
  const groups = [
    ["Only in this branch", added.map((id) => [id, inBranch(id)] as const)],
    ["Different in it", changed.map((id) => [id, inBranch(id)] as const)],
    ["Not in it", removed.map((id) => [id, removedNames?.[id] ?? id] as const)],
  ] as const;
  const isSame =
    groups.every(([, all]) => !all.length) &&
    !value.documentChanges?.length &&
    !value.removedDocuments.length;
  if (isSame) return <p>Its records and documents are those of today.</p>;
  return (
    <>
      {groups.map(
        ([said, all]) =>
          all.length > 0 && (
            <section key={said}>
              <h3>{said}</h3>
              <ul>
                {all.map(([id, name]) => (
                  <li key={id}>{name}</li>
                ))}
              </ul>
            </section>
          ),
      )}
      <DocumentChanges of={value} gone="is not in it." />
    </>
  );
}
