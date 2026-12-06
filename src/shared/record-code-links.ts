// SPDX-License-Identifier: MIT
import { z } from "zod";

/** One planning record's requirement links to code, as Studio shows them. */
export const recordCodeLinksSchema = z.object({
  links: z.array(
    z.object({
      id: z.string(),
      state: z.string(),
      recordChanged: z.boolean(),
      name: z.string(),
      kind: z.string(),
      path: z.string(),
      line: z.number().nullable(),
      message: z.string(),
    }),
  ),
  /** Files changed since the last code index; states may be out of date. */
  staleFiles: z.number(),
  complete: z.boolean(),
});
export type RecordCodeLinks = z.infer<typeof recordCodeLinksSchema>;
