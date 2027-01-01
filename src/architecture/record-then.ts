// SPDX-License-Identifier: MIT
/** One record as an earlier version of the plan has it, from what is kept of
 * its own changes: the rest of that version is not read for it. */
import type { DatabaseSync as Database } from "node:sqlite";
import { unpackText } from "../storage/packed-text.js";
import { architectureLimits } from "./limits.js";
import { saidToOthers } from "./plan-entity.js";
import { hasRecordHistory } from "./save-runs.js";
import { planLine } from "./saved-on.js";
import type { ArchitectureEntity, PlanItem } from "./schema.js";
import { storeRecordSide, type ArchitectureStore } from "./store.js";

/** As it was saved, to the letter: a hash of it is the one that it had. */
export const keptItem = (body: unknown) =>
  JSON.parse(unpackText(body, architectureLimits.documentBytes)) as PlanItem;

/** What tells whether a record is another for those that are connected with it:
 * where it is, and what it says to them (`targetChanged`). */
export const asOthersSee = (document: string, said: string) =>
  `${document} ${said}`;
export const entitySeen = ({
  document,
  linkHash,
  relationshipHash,
  contentHash,
}: Pick<
  ArchitectureEntity,
  "document" | "linkHash" | "relationshipHash" | "contentHash"
>) => asOthersSee(document, linkHash ?? relationshipHash ?? contentHash);

/** How the record `id` was seen by others in a version of the plan; none where
 * it was not there. */
export function seenInVersions(store: ArchitectureStore, id: string) {
  const { db } = store,
    known = new Map<string, string | undefined>(),
    kept = id.startsWith("plan:") ? fromItsChanges(db, id.slice(5)) : undefined;
  const whole = (revision: string) => {
    const entity = storeRecordSide(store, revision)?.side.view.entity(id);
    return entity && entitySeen(entity);
  };
  return (revision: string) => {
    if (!known.has(revision))
      known.set(revision, kept?.(revision) ?? whole(revision));
    return known.get(revision);
  };
}

/** None where its changes do not say it for certain: they are kept of the
 * versions that the plan of today came from, and not from its beginning in
 * each project; and two documents can have a record of one ID. */
function fromItsChanges(db: Database, id: string) {
  if (!hasRecordHistory(db)) return undefined;
  const line = planLine(db),
    ordinal = db.prepare(
      "SELECT ordinal FROM checkpoint_log WHERE checkpoint = ?",
    ),
    changes = db.prepare(
      "SELECT h.checkpoint, h.document, h.body FROM plan_record_history AS h JOIN checkpoint_log AS l ON l.checkpoint = h.checkpoint WHERE h.id = ? AND l.ordinal <= ? ORDER BY h.seq DESC",
    );
  return (revision: string): string | undefined => {
    if (!line.has(revision)) return undefined;
    // The last that is kept of it in each document.
    const last = new Map<string, unknown>();
    for (const row of changes.iterate(id, ordinal.get(revision)!.ordinal!)) {
      if (!line.has(String(row.checkpoint))) return undefined;
      const document = String(row.document);
      if (!last.has(document)) last.set(document, row.body);
    }
    const there = [...last].filter(([, body]) => body !== null);
    if (there.length !== 1) return undefined;
    const [[document, body]] = there as [[string, unknown]];
    return asOthersSee(document, saidToOthers(keptItem(body)));
  };
}
