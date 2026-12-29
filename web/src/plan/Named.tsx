// SPDX-License-Identifier: MIT
// How a record is called where another one speaks of it.
import { shownRecordId } from "../display";

export interface CalledRecord {
  name?: string;
  key?: string;
  kind?: string;
  document?: string;
}

export const Named = ({
  id,
  record,
  apart,
}: {
  id: string;
  record: CalledRecord | undefined;
  /** What tells it from another of that name beside it (`tellApart`). */
  apart?: string | undefined;
}) => (
  <>
    {record?.name || record?.key || (id.startsWith("plan:") ? "" : id)}
    {record?.kind === "heading" && ` (section of ${record.document})`}
    {(id.startsWith("plan:") || apart) && (
      <>
        {" "}
        <code>{id.startsWith("plan:") ? shownRecordId(id) : apart}</code>
      </>
    )}
  </>
);

/** Of records that stand together, what tells each from others of its name: its
 * key, its document where they share that too, or its ID. Nothing where no
 * other has the name. One of the plan always has its ID beside it. */
export function tellApart(
  ids: Iterable<string>,
  byId: ReadonlyMap<string, CalledRecord>,
) {
  const counts = new Map<string, number>(),
    of = ({ name }: CalledRecord, ...more: (string | undefined)[]) =>
      JSON.stringify([name, ...more]),
    count = (what: string) => counts.set(what, (counts.get(what) ?? 0) + 1),
    keyOf = (record: CalledRecord) => of(record, "key", record.key),
    documentOf = (record: CalledRecord) =>
      of(record, "document", record.document);
  for (const id of new Set(ids)) {
    const record = byId.get(id);
    if (record?.name)
      for (const what of [of(record), keyOf(record), documentOf(record)])
        count(what);
  }
  return (id: string): string | undefined => {
    const record = byId.get(id);
    if (!record || (counts.get(of(record)) ?? 0) < 2) return;
    return counts.get(keyOf(record)) === 1
      ? record.key
      : counts.get(documentOf(record)) === 1
        ? record.document
        : id;
  };
}
