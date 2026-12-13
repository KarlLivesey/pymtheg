// SPDX-License-Identifier: MIT
import { z } from "zod";
/** A trial supplies its own inputs. Only operation outcomes come from scope. */
export const trialScopeSchema = z
  .object({
    results: z.record(z.string(), z.array(z.unknown())).optional(),
  })
  .strict();
export type TrialScope = z.infer<typeof trialScopeSchema>;

/** Each trial input represents one whole example, including lists and records. */
export function trialDomains(
  inputs: Record<string, unknown>,
  scope?: TrialScope,
) {
  return {
    inputs: Object.fromEntries(
      Object.entries(inputs).map(([name, value]) => [name, [value]]),
    ),
    ...(scope?.results ? { results: scope.results } : {}),
  };
}

const spanSchema = z
  .object({
    file: z.string(),
    start: z.number().int().nonnegative(),
    end: z.number().int().nonnegative(),
  })
  .strict();
export const trialSchema = z
  .object({
    schema: z.literal("pymtheg.trial/v1"),
    snapshotId: z.string(),
    completion: z.enum([
      "complete",
      "unsupported",
      "violated",
      "limited",
      "cancelled",
    ]),
    steps: z.number().int().nonnegative(),
    output: z.unknown(),
    message: z.string(),
    assumptions: z.array(z.string()),
    entryChoices: z.array(z.string()).optional(),
    unusedOutcomes: z.array(z.string()).optional(),
    violation: z
      .object({
        code: z.string(),
        message: z.string(),
        span: spanSchema,
        condition: spanSchema.optional(),
      })
      .strict()
      .optional(),
  })
  .strict();
export type TrialResult = z.infer<typeof trialSchema>;
