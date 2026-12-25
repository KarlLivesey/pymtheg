// SPDX-License-Identifier: MIT
import { personInStudio } from "../architecture/recent-saves.js";
import { z } from "zod";
import { isFunctionKind } from "../architecture/function-design.js";
import { architectureDetail } from "../architecture/model.js";
import { planItemSchema } from "../architecture/schema.js";
import { readStoreDocument } from "../architecture/store.js";
import { revisionView } from "./service-revision-index.js";
import { savePlanItem, StudioError, type StudioService } from "./service.js";

const id = z.string().startsWith("plan:").min(6).max(125);
const caller = z.object({
  revision: z.string().min(1),
  from: id,
});
const call = z.union([
  caller.extend({ action: z.literal("add").default("add"), to: id }),
  // An imported link can hold a longer target than a valid record ID.
  caller.extend({
    action: z.literal("remove"),
    to: z.string().startsWith("plan:").max(8192),
  }),
]);

/** Change one explicit call in the caller's stored definition. The picker
 * and both endpoints belong to the same revision, even on a save retry. */
export async function changeDesignCall(
  service: StudioService,
  data: unknown,
  signal: AbortSignal,
) {
  const request = call.safeParse(data);
  if (!request.success)
    throw new StudioError(400, "Choose a caller and a destination.");
  const { revision, from, to, action } = request.data;
  const read = await revisionView(service.architecture, revision);
  if (!read) throw new StudioError(404, "No saved design.");
  // Removal matches the stored link exactly, even when its target is
  // missing or has multiple definitions. It never edits a destination.
  const records = read.view.withIdMany(action === "add" ? [from, to] : [from]);
  function endpoint(key: string) {
    const matches = records.get(key);
    const record = matches?.length === 1 ? matches[0] : undefined;
    if (!record || record.conflictOf || !isFunctionKind(record.kind))
      throw new StudioError(
        409,
        "Choose a unique function or method as the " +
          (key === from ? "caller." : "destination."),
      );
    return record;
  }
  const source = endpoint(from);
  if (action === "add") endpoint(to);
  const document = readStoreDocument(read.store, revision, source.document);
  const item = planItemSchema.parse(
    architectureDetail(document, source.pointer),
  );
  if ("plan:" + item.id !== from)
    throw new StudioError(409, "The caller no longer matches this record.");
  const index = item.links.findIndex(
    (link) => link.kind === "calls" && link.target === to,
  );
  if (action === "remove") {
    if (index < 0)
      throw new StudioError(409, "This call is no longer recorded.");
    item.links.splice(index, 1);
  } else {
    if (index >= 0)
      throw new StudioError(409, "This call is already recorded.");
    item.links.push({ kind: "calls", target: to });
  }
  const saved = await savePlanItem(
    service,
    revision,
    item,
    action === "remove" ? "Remove planned call" : "Add planned call",
    signal,
    {
      document: source.document,
      originalId: item.id,
      requireCurrent: true,
    },
    personInStudio,
  );
  return { id: saved.id };
}
