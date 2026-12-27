// SPDX-License-Identifier: MIT
import { architectureLimits } from "./limits.js";
import { z } from "zod";
import { planItemSchema } from "./schema.js";
/** The stored draft is its JSON text, so the limit bounds that whole text. */
export const draftTooLarge = "Architecture draft exceeds 16 MiB";
export function draftWithinLimit(text: string) {
  return (
    text.length <= architectureLimits.draftBytes &&
    new TextEncoder().encode(text).length <= architectureLimits.draftBytes
  );
}
/** Where a new record is to go, as it was chosen while it is written. */
const newPlaceSchema = z
  .object({
    /** Into the open version. */
    isPlanned: z.boolean(),
    /** Its group there; without one, that of the record `beside` it. */
    group: z.string().max(120).optional(),
    beside: z.string().max(8192).optional(),
  })
  .strict();
export type NewPlace = z.infer<typeof newPlaceSchema>;
const draftKinds = z.discriminatedUnion("kind", [
  z
    .object({
      kind: z.literal("plan"),
      target: z
        .object({
          document: z.string(),
          originalId: z.string(),
          itemIndex: z.number().int().nonnegative().optional(),
        })
        .optional(),
      place: newPlaceSchema.optional(),
      baseRevision: z.string(),
      item: planItemSchema.extend({
        // A new record's ID may be empty: it is assigned when it is saved.
        id: z.string().max(120),
        title: z.string().max(240),
        owner: z.string().max(120),
      }),
    })
    .strict(),
  z
    .object({
      kind: z.literal("document"),
      createOnly: z.boolean().optional(),
      baseRevision: z.string(),
      label: z.string().max(160),
      document: z
        .object({
          path: z.string().max(4096),
          text: z.string().max(architectureLimits.draftBytes),
        })
        .strict(),
    })
    .strict(),
]);
export const architectureDraftSchema = draftKinds.refine(
  (draft) => draftWithinLimit(JSON.stringify(draft)),
  { message: draftTooLarge, abort: true },
);
export type ArchitectureDraft = z.infer<typeof architectureDraftSchema>;
/** A recovery draft's session: a Studio tab's key, letters, digits, `-`
 * and `_`. */
export const draftKeySchema = z
  .string()
  .regex(
    /^[A-Za-z0-9_-]{1,64}$/,
    "A draft session key is 1-64 letters, digits, - or _",
  );
export const architectureDraftViewSchema = z
  .object({
    version: z.number().int().nonnegative(),
    draft: architectureDraftSchema.nullable(),
    /** While this session has no draft: one another session left (another
     * tab, open or since closed), which this one may take over. */
    elsewhere: z
      .object({
        tab: z.string(),
        version: z.number().int().nonnegative(),
        draft: architectureDraftSchema,
      })
      .strict()
      .optional(),
  })
  .strict();
