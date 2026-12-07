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
export const architectureDraftViewSchema = z
  .object({
    version: z.number().int().nonnegative(),
    draft: architectureDraftSchema.nullable(),
  })
  .strict();
