// SPDX-License-Identifier: MIT
// What is different in a separate branch from the plan of today: how much,
// its records by their names, and the words of its documents.
import { useEffect, useMemo } from "react";
import type { ArchitectureEntity } from "../../../src/architecture/schema";
import type { TakenBack } from "../../../src/shared/plan-changes";
import { capital, few } from "../../../src/shared/project-sentence";
import { writeAddress } from "../address";
import { useRead } from "../home/useRead";
import {
  DifferenceWaits,
  DocumentChanges,
  useDifference,
} from "./DocumentChanges";
import { Named, type One } from "./Named";

/** So many of each are named: an imported branch can have thousands. */
const most = 200;

export function BranchDifference({
  branch,
  round,
  onCompared,
  byId,
  need,
}: {
  branch: string;
  /** Changes with the plan. */
  round: number;
  /** Which version it was compared with, once what is different is shown. */
  onCompared: (version: string | undefined) => void;
  /** The records of the branch that were looked up. */
  byId: Map<string, ArchitectureEntity>;
  need: (ids: Iterable<string | undefined>) => void;
}) {
  // The plan of today, also where the page still knows an earlier one.
  const head = useRead<TakenBack>(
      `plan-changes/back?${new URLSearchParams({ to: branch }).toString()}`,
      round,
    ),
    active = head.value?.active;
  const { value, error, retry } = useDifference(branch, active ?? ""),
    compared = value ? active : undefined;
  useEffect(() => {
    onCompared(compared);
    return () => onCompared(undefined);
  }, [compared, onCompared]);
  const added = useMemo(() => value?.added.slice(0, most) ?? [], [value]);
  useEffect(() => need(added), [added, need]);
  if (!value)
    return <DifferenceWaits error={head.error || error} retry={retry} />;
  const { changed, removed, removedNames, recordChanges } = value,
    names = new Map(recordChanges?.map(({ id, name }) => [id, name])),
    documents = value.documentChanges?.length ?? 0,
    lostDocuments = value.removedDocuments.length;
  const groups = [
    {
      said: "Only in this branch",
      count: value.added.length,
      all: added.map((id) => ({ id, title: byId.get(id)?.name ?? id })),
      isThere: true,
    },
    {
      said: "Different in it",
      count: changed.length,
      all: changed
        .slice(0, most)
        .map((id) => ({ id, title: names.get(id) ?? id })),
      isThere: true,
    },
    {
      said: "Not in it",
      count: removed.length,
      all: removed
        .slice(0, most)
        .map((id) => ({ id, title: removedNames?.[id] ?? id })),
      isThere: false,
    },
  ].filter(({ count }) => count > 0);
  if (!groups.length && !documents && !lostDocuments)
    return <p>Its records and documents are those of today.</p>;
  const parts = [
    value.added.length &&
      few(value.added.length, "record is", "records are") +
        " only in this branch",
    changed.length &&
      few(changed.length, "record is", "records are") + " different in it",
    removed.length &&
      few(removed.length, "record is", "records are") + " not in it",
    documents &&
      few(documents, "document is", "documents are") +
        " new or different in it",
    lostDocuments &&
      few(lostDocuments, "document is", "documents are") + " not in it",
  ].filter((part) => typeof part === "string");
  const last = parts.pop()!;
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
      <p>{capital(parts.length ? `${parts.join(", ")} and ${last}` : last)}.</p>
      {groups.map(({ said, count, all, isThere }) => (
        <section key={said}>
          <h3>{said}</h3>
          <Named
            all={all}
            count={count}
            {...(isThere ? { nameOf: inBranch } : {})}
          />
        </section>
      ))}
      <DocumentChanges of={value} gone="is not in it." />
    </div>
  );
}
