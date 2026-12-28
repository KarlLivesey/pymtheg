// SPDX-License-Identifier: MIT
/** One record planned into a version, as MCP's plan_versions and the CLI's
 * `plan add --file` take it (src/architecture/plan-records.ts applies it). */
import { z } from "zod";
import { functionDesignSchema } from "./function-design.js";
import { ticketSchema, mostTickets } from "../shared/ticket-names.js";
import {
  planConnectionKinds,
  planItemSchema,
  planKindSchema,
  planLocationSchema,
} from "./schema.js";

const id = z.string().min(1).max(120);

export const plannedItemSchema = z
  .object(
    {
      item: id,
      expectedHash: z
        .string()
        .regex(/^[0-9a-f]{64}$/)
        .optional()
        .describe(
          "When editing, send contentHash from item. A changed or missing record refuses the whole batch.",
        ),
      group: z.string().max(120).optional(),
      title: z
        .string()
        .max(240)
        .optional()
        .describe("required to create a new record"),
      note: planItemSchema.shape.detail
        .optional()
        .describe("what the item is for; replaces the record's note"),
      kind: planKindSchema
        .optional()
        .describe(
          "a new record's kind (default requirement), or a changed kind. Code kinds (module, type, interface, function, method, field, constant) name what the item will be in code; actor, external-system, data-store and event name things around it; a question is better asked with the questions tool; a decision that satisfies it answers it once accepted.",
        ),
      acceptance: planItemSchema.shape.acceptance
        .optional()
        .describe("how we will know it is done; replaces the old text"),
      functionDesign: functionDesignSchema
        .nullable()
        .optional()
        .describe(
          "Why a function or method exists, its inputs, outputs, failures and recovery in plain text. Replaces the whole description. null removes it.",
        ),
      owner: z.string().min(1).max(120).optional(),
      parent: id
        .nullable()
        .optional()
        .describe(
          "the record this one is part of (a module's types and functions, a component's modules); null removes it",
        ),
      requires: z
        .literal("parts")
        .nullable()
        .optional()
        .describe(
          "parts: only all its live parts (records whose parent it is) build it; its own code links and satisfiers do not. For a requirement whose clauses each need their own code. null removes it",
        ),
      location: planLocationSchema
        .nullable()
        .optional()
        .describe(
          "where it is meant to live in code: project-relative path (folder or file), intended symbol name, signature; replaces the old one, null removes it",
        ),
      status: planItemSchema.shape.status
        .optional()
        .describe(
          "the record's status; a decision or risk counts as done when accepted, implemented or reviewed; superseded counts as dropped",
        ),
      connections: z
        .array(
          z
            .object({
              kind: z.enum(planConnectionKinds),
              to: id,
            })
            .strict(),
        )
        .max(50)
        .optional()
        .describe("planned connections from this record, added"),
      disconnect: z
        .array(
          z
            .object({
              kind: z.enum(planConnectionKinds),
              to: id,
            })
            .strict(),
        )
        .max(50)
        .optional()
        .describe(
          "planned connections from this record, removed; each must exist",
        ),
      tickets: z
        .array(ticketSchema)
        .max(mostTickets)
        .optional()
        .describe(
          "names of tickets in a tracker that this record is about (SHOP-142), added; they go into Git with the plan, and nothing is fetched. item takes a ticket's name too: look there first, so that no ticket gets two records",
        ),
      dropTickets: z
        .array(ticketSchema)
        .max(mostTickets)
        .optional()
        .describe("tickets taken off this record; each must be on it"),
      code: z
        .array(z.string().min(1).max(4096))
        .min(1)
        .max(50)
        .optional()
        .describe(
          "the record's code, as requirement_links add selects it (a name, qualified identity, path:line or symbol: ref): linked in the same change, each checked as a single add; if any is refused, nothing is saved",
        ),
    },
    {
      // An item given as a bare name: say what an item looks like.
      error: (issue) =>
        issue.code === "invalid_type"
          ? "each item is an object such as {“item”: “checkout”, “title”: “Checkout”}"
          : undefined,
    },
  )
  .strict();
