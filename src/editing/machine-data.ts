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
            type: z.enum(["Bool", "Nat", "Int", "Duration"]),
            min: z.string().max(30),
            max: z.string().max(30),
            initial: expression,
          })
          .strict(),
      )
      .min(1)
      .max(20),
    /** `clock 1min when guard;`: time passes in whole steps. */
    clock: z
      .object({ step: z.string().max(30), guard: expression.optional() })
      .strict()
      .optional(),
    /** `timer age upto 30min;`: counts the time passed since a reset. */
    timers: z
      .array(
        z
          .object({ name, upto: z.string().max(30), initial: expression })
          .strict(),
      )
      .max(10)
      .optional(),
    events: z
      .array(
        z
          .object({
            name,
            forEach,
            /** Happens eventually if it stays possible (weak fairness). */
            fair: z.boolean().optional(),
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
    /** `eventually done after p = q;`: q holds at or after every p. */
    eventually: z
      .array(
        z
          .object({ name, forEach, after: expression.optional(), expression })
          .strict(),
      )
      .max(20)
      .optional(),
  })
  .strict();
export type MachineDefinition = z.infer<typeof machineDefinitionSchema>;
