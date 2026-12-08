// SPDX-License-Identifier: MIT
/**
 * A save prepared where its design is indexed (the architecture worker):
 * the next snapshot's documents, the planning checks against the head, and
 * the records recorded history keeps of it. Only these travel back, so the
 * thread that saves never holds the design's index; a later read indexes
 * it again from the worker's kept per-document results.
 */
import { z } from "zod";
import { indexRecords } from "../storage/recorded-history.js";
import { planRecordNameProblem } from "./design-text.js";
import {
  planningIntegrityRegression,
  removedRecords,
} from "./planning-integrity.js";
import {
  indexSchema,
  type ArchitectureDocument,
  type ArchitectureIndex,
} from "./schema.js";

export const preparedSaveSchema = z
  .object({
    /** The next snapshot's identity (its index's `snapshotHash` or ID). */
    id: z.string(),
    documents: indexSchema.shape.documents,
    warnings: z.array(z.string()),
    /** Why a native plan record cannot name its design file, or null. */
    nameProblem: z.string().nullable(),
    /** Why the planning rules refuse the change, or null. */
    regression: z.string().nullable(),
    /** Planning records the head has and the next design does not. */
    removed: z.array(z.string()),
    /** Recorded-history records, flat (`indexRecords`): checked for their
     * shape, not parsed one by one. */
    records: z.custom<string[]>((value) => {
      if (!Array.isArray(value) || value.length % 3) return false;
      // By index: a hole is refused (`every` would skip it).
      for (let i = 0; i < value.length; i++)
        if (typeof value[i] !== "string") return false;
      return true;
    }, "Recorded-history records are kind, key and digest strings"),
  })
  .strict();
export type PreparedSave = z.infer<typeof preparedSaveSchema>;

/** The save of `after` over the head `before` (null for a first save). */
export function prepareSave(
  before: ArchitectureIndex | null,
  after: ArchitectureIndex,
  /** The documents `after` indexes. */
  documents: readonly ArchitectureDocument[],
): PreparedSave {
  return {
    id: after.snapshotHash ?? after.id,
    documents: after.documents,
    warnings: after.warnings,
    nameProblem: planRecordNameProblem(after.entities, documents),
    // A first save is checked against an empty design, as any later save
    // is against its head: duplicate IDs and the other planning rules hold
    // from the start.
    regression: planningIntegrityRegression(
      before ?? { ...after, entities: [], edges: [] },
      after,
    ),
    removed: before ? removedRecords(before, after) : [],
    // Digested in the schema's form, as an index read back from the worker
    // is: an unchanged entity keeps the digest it was recorded with.
    records: indexRecords({
      ...after,
      entities: indexSchema.shape.entities.parse(after.entities),
      edges: indexSchema.shape.edges.parse(after.edges),
    }),
  };
}
