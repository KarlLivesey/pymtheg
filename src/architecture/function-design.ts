// SPDX-License-Identifier: MIT
import { z } from "zod";
import { planTextLimit } from "./schema.js";

export function isFunctionKind(kind: string) {
  return kind === "function" || kind === "method";
}

const text = z.string().min(1).max(planTextLimit).optional();
export const functionDesignSchema = z
  .object({
    why: text,
    inputs: text,
    outputs: text,
    failures: text,
    recovery: text,
  })
  .strict()
  .refine(
    (value) => Object.values(value).some(Boolean),
    "Describe at least one part of the function",
  );

export type FunctionDesign = z.infer<typeof functionDesignSchema>;

/** Older plans allow arbitrary extension fields. Read only this shape so
 * another use of the same key stays intact and cannot break the reader. */
export function functionDesignOf(item: Record<string, unknown>) {
  if (item.functionDesign === undefined) return undefined;
  return functionDesignSchema.safeParse(item.functionDesign).data;
}
