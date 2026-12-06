// SPDX-License-Identifier: MIT
import { z } from "zod";

/** One planning record's requirement links to code, as Studio shows them. */
export const recordCodeLinksSchema = z.object({
  links: z.array(
    z.object({
      id: z.string(),
      /** The stored target's digest, sent back with a removal. */
      target: z.string(),
      state: z.string(),
      recordChanged: z.boolean(),
      name: z.string(),
      kind: z.string(),
      path: z.string(),
      line: z.number().nullable(),
      message: z.string(),
    }),
  ),
  /** No link yet: the link the record's planned location proposes (only when
   * exactly one symbol is there), or why none is; null without a location. */
  proposal: z
    .object({
      status: z.enum([
        "proposed",
        "ambiguous",
        "missing",
        "unverifiable",
        "present",
      ]),
      reason: z.string(),
      ref: z.string().nullable(),
      name: z.string().nullable(),
      /** The proposed symbol's kind (shown before it is accepted). */
      kind: z.string().nullable(),
      path: z.string().nullable(),
      line: z.number().nullable(),
    })
    .nullable(),
  /** Files changed since the last code index; states may be out of date. */
  staleFiles: z.number(),
  complete: z.boolean(),
});
export type RecordCodeLinks = z.infer<typeof recordCodeLinksSchema>;
