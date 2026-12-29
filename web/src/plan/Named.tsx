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
  const byName = new Map<string, CalledRecord[]>();
  for (const id of new Set(ids)) {
    const record = byId.get(id);
    if (!record?.name) continue;
    const alike = byName.get(record.name);
    if (alike) alike.push(record);
    else byName.set(record.name, [record]);
  }
  return (id: string): string | undefined => {
    const record = byId.get(id),
      alike = byName.get(record?.name ?? "") ?? [];
    if (!record || alike.length < 2) return;
    const isAlone = (what: "key" | "document") =>
      alike.filter((other) => other[what] === record[what]).length === 1;
    return isAlone("key")
      ? record.key
      : isAlone("document")
        ? record.document
        : id;
  };
}
