// SPDX-License-Identifier: MIT
/** A change can be bigger than a tool reply. Keep only its compact outcomes
 * on this connection, so continuing a receipt never replays the write or
 * reads a later version of the records. */
import { randomUUID } from "node:crypto";
import type { PlanVersionResult } from "../architecture/plan-version-change.js";
import { PlanVersionError } from "../architecture/plan-versions.js";
import { agentLimits } from "./limits.js";

function batch(result: PlanVersionResult, ids: string[]) {
  const changes = new Map(result.recordChanges?.map((r) => [r.item, r]));
  const states = new Map(result.selected?.map((r) => [r.item, r]));
  return {
    id: randomUUID(),
    revision:
      result.savedEntry?.revision ?? result.checkpoint ?? result.revision,
    statusRevision: result.revision,
    version: result.version!.id,
    ...(result.dependencyCycle
      ? { dependencyCycle: result.dependencyCycle }
      : {}),
    items: result.savedEntry
      ? [result.savedEntry.outcome]
      : ids.map((item) => ({
          ...(changes.get(item) ?? { item, created: false, changed: [] }),
          ...(states.get(item) ?? { state: null }),
        })),
  };
}
type Batch = ReturnType<typeof batch>;
export type Receipts = Map<string, Batch>;

function page(batch: Batch, offset: number, limit: number) {
  const { items, ...header } = batch;
  // Both text and structuredContent travel over MCP. Reserve room for
  // escaping and the envelope. IDs and groups are at most 120 characters.
  let bytes = Buffer.byteLength(JSON.stringify(header));
  let end = offset;
  for (const item of items.slice(offset, offset + limit)) {
    bytes += Buffer.byteLength(JSON.stringify(item));
    if (bytes > agentLimits.linkResponseBytes / 4) break;
    end++;
  }
  return {
    ...header,
    total: items.length,
    offset,
    items: items.slice(offset, end),
    next:
      end < items.length
        ? { action: "receipt", receipt: batch.id, offset: end, limit }
        : null,
  };
}

export function saveReceipt(
  receipts: Receipts,
  result: PlanVersionResult,
  ids: string[] | undefined,
  limit: number,
) {
  if (!ids && !result.savedEntry) return;
  const saved = batch(result, ids ?? []);
  const first = page(saved, 0, limit);
  if (first.next) {
    // At most three paged changes of at most 200 inputs each.
    if (receipts.size >= 3) receipts.delete(receipts.keys().next().value!);
    receipts.set(saved.id, saved);
  }
  return first;
}

export function readReceipt(
  receipts: Receipts,
  id: string | undefined,
  offset: number,
  limit: number,
) {
  const saved = id && receipts.get(id);
  if (!saved)
    throw new PlanVersionError(
      "invalid-input",
      "Use receipt.next on the same connection for one of the last three paged changes. If it expired, read current status before making another change.",
    );
  return page(saved, offset, limit);
}
