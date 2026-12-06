// SPDX-License-Identifier: MIT
import { z } from "zod";

const name = z.string().max(120);
const expression = z.string().max(1000);
/** `w in workers`: repeat for each index below a size. */
const forEach = z
  .array(z.object({ name, size: name }).strict())
  .max(4)
  .optional();
export const machineDefinitionSchema = z
  .object({
    kind: z.literal("machine"),
    name,
    /** Fixed sizes, `machine Pool(workers: Nat = 3)`. */
    sizes: z
      .array(z.object({ name, value: z.string().max(30) }).strict())
      .max(10)
      .optional(),
    states: z
      .array(
        z
          .object({
            name,
            /** One value per index below this size; blank for one value. */
            size: name.optional(),
            type: z.enum(["Bool", "Nat", "Int"]),
            min: z.string().max(30),
            max: z.string().max(30),
            initial: expression,
          })
          .strict(),
      )
      .min(1)
      .max(20),
    events: z
      .array(
        z
          .object({
            name,
            forEach,
            guard: expression,
            updates: z
              .array(
                z
                  .object({
                    state: name,
                    index: expression.optional(),
                    value: expression,
                  })
                  .strict(),
              )
              .max(20),
          })
          .strict(),
      )
      .max(20),
    invariants: z
      .array(z.object({ name, forEach, expression }).strict())
      .max(20),
  })
  .strict();
export type MachineDefinition = z.infer<typeof machineDefinitionSchema>;
