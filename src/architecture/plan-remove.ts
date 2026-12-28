// SPDX-License-Identifier: MIT
/** Removing a planning record, the one rule the CLI (`plan remove`), MCP
 * (`plan_versions` remove) and Studio share. A record is removed only when
 * nothing depends on it: no other record's connection or parent, no
 * document reference, no active code link and no finished version (whose
 * history keeps it). Otherwise the refusal names what depends on it.
 * Removal is a new plan checkpoint, so earlier revisions keep the record;
 * its entry in the open version is removed in the same transaction. */
import { withStore } from "./code-links-store.js";
import { contentHash } from "./plan-entity.js";
import type { CodeLinkOptions } from "./code-links-types.js";
import {
  planToChange,
  saveRecords,
  type RecordWriteInput,
} from "./plan-versions-store.js";
import { staleAttempts } from "./import-merge.js";
import {
  entryDigest,
  PlanVersionError,
  staleConflict,
} from "./plan-versions.js";
import * as table from "./plan-versions-table.js";
import { readStoreView } from "./store.js";
import { activeCodeLinkCount } from "./store-records.js";

export type RemovePlanRecordInput = CodeLinkOptions &
  RecordWriteInput & {
    item: string;
    /** The record's content hash as the caller showed it: the removal is
     * refused, deleting nothing, when the record has changed since. */
    expectedHash?: string;
    /** Its entry in the open version as the caller knows it (`entryDigest`),
     * null for none: refused likewise when it was moved, dropped or planned
     * since. */
    expectedEntry?: string | null;
  };

/** A removal read from a plan another write then moved (another writer, or
 * Studio taking in a changed design folder first) is read and checked again
 * on the newer plan; anything it refuses there is refused. */
export async function removePlanRecord(
  input: RemovePlanRecordInput,
): Promise<{ removed: string; checkpoint: string }> {
  for (let attempt = 1; ; attempt++)
    try {
      return await removeOnce(input);
    } catch (error) {
      if (!staleConflict(error) || attempt >= staleAttempts) throw error;
    }
}
async function removeOnce(
  input: RemovePlanRecordInput,
): Promise<{ removed: string; checkpoint: string }> {
  const item = input.item.replace(/^plan:/, ""),
    id = "plan:" + item;
  const { root, snapshot } = await planToChange(input);
  const definitions = snapshot.plan.items.filter((i) => i.id === item).length;
  if (!definitions)
    throw new PlanVersionError(
      "item-not-found",
      `No planning record ${item}.`,
      [item],
    );
  // A duplicated ID names several authored definitions; removing by ID would
  // drop them all, so the duplicate is resolved first.
  if (definitions > 1)
    throw new PlanVersionError(
      "record-in-use",
      `${item} has ${definitions} definitions; resolve the duplicate first (edit one to a new ID), then delete.`,
      [item],
    );
  // The removal saves on this snapshot's revision (a newer one refuses it),
  // so the record compared here is the one deleted.
  if (
    input.expectedHash !== undefined &&
    contentHash(snapshot.plan.items.find((i) => i.id === item)!) !==
      input.expectedHash
  )
    throw new PlanVersionError(
      "conflict",
      `${item} changed since you opened it; nothing was deleted.`,
      [item],
    );
  // Connections and parts within the plan, then references from documents
  // and other planning files, all at the revision the removal is saved on.
  const users = new Set(
    snapshot.plan.items
      .filter(
        (i) =>
          i.id !== item &&
          (i.parent === id || i.links.some((l) => l.target === id)),
      )
      .map((i) => "plan:" + i.id),
  );
  await withStore(root, false, input.writer, (store) => {
    const view = store && readStoreView(store);
    for (const edge of view ? view.edgesInto(id) : [])
      if (!edge.unresolved && edge.from !== id) users.add(edge.from);
  });
  if (users.size)
    throw new PlanVersionError(
      "record-in-use",
      `${item} is used by ${[...users].slice(0, 20).join(", ")}${users.size > 20 ? ` and ${users.size - 20} more` : ""}. Remove those connections first, or mark ${item} superseded.`,
      [...users],
    );
  const checkpoint = await saveRecords(
    input,
    root,
    snapshot,
    snapshot.plan.items.filter((i) => i.id !== item),
    `Removed planning record ${item.length > 120 ? item.slice(0, 119) + "…" : item}`,
    (db, recorded) => {
      const links = activeCodeLinkCount(db, id);
      if (links)
        throw new PlanVersionError(
          "record-in-use",
          `${item} has ${links} code link${links === 1 ? "" : "s"}. Remove ${links === 1 ? "it" : "them"} first, or mark ${item} superseded.`,
          [item],
        );
      if (input.expectedEntry !== undefined) {
        const open = table.openVersion(db),
          entry = open && table.versionEntry(db, open.id, item);
        if ((entry ? entryDigest(entry) : null) !== input.expectedEntry)
          throw new PlanVersionError(
            "entry-changed",
            `${item} changed its place in the plan since; nothing was deleted.`,
            [item],
          );
      }
      table.removeItemIn({ db, recorded }, item);
    },
  );
  return { removed: item, checkpoint };
}
