// SPDX-License-Identifier: MIT
/** Removing a planning record, the one rule the CLI (`plan remove`), MCP
 * (`plan_versions` remove) and Studio share. A record is removed only when
 * nothing depends on it: no other record's connection or parent, no
 * document reference, no active code link and no finished version (whose
 * history keeps it). Otherwise the refusal names what depends on it.
 * Removal is a new plan checkpoint, so earlier revisions keep the record;
 * its entry in the open version is removed in the same transaction. */
import { withStore } from "./code-links-store.js";
import type { CodeLinkOptions } from "./code-links-types.js";
import {
  planRebaseAttempts,
  planToChange,
  saveRecords,
  type RecordWriteInput,
} from "./plan-versions-store.js";
import { PlanVersionError } from "./plan-versions.js";
import * as table from "./plan-versions-table.js";
import { readStoreIndex } from "./store.js";
import { activeCodeLinkCount } from "./store-records.js";

export type RemovePlanRecordInput = CodeLinkOptions &
  RecordWriteInput & { item: string };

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
      const moved = (error as { headMoved?: boolean }).headMoved === true;
      if (!moved || attempt >= planRebaseAttempts) throw error;
    }
}
async function removeOnce(
  input: RemovePlanRecordInput,
): Promise<{ removed: string; checkpoint: string }> {
  const item = input.item.replace(/^plan:/, ""),
    id = "plan:" + item;
  const { root, snapshot } = await planToChange(input);
  if (!snapshot.plan.items.some((i) => i.id === item))
    throw new PlanVersionError(
      "item-not-found",
      `No planning record ${item}.`,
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
    for (const edge of (store && readStoreIndex(store)?.edges) ?? [])
      if (edge.to === id && !edge.unresolved && edge.from !== id)
        users.add(edge.from);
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
      table.removeItemIn({ db, recorded }, item);
    },
  );
  return { removed: item, checkpoint };
}
