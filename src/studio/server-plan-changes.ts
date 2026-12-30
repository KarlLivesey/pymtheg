// SPDX-License-Identifier: MIT
/** What changed in the plan since a time, for its history. What is a change and
 * how it is read, is architecture/plan-changes.ts. */
import { z } from "zod";
import { open } from "../architecture/access.js";
import { planChanges } from "../architecture/plan-changes.js";
import type { PlanChanges } from "../shared/plan-changes.js";
import type { StudioRoute } from "./server-http.js";
import { StudioError } from "./service.js";
import { here } from "./visit.js";

export interface PlanChangesRead extends PlanChanges {
  /** When somebody was here before, as on Home; null where nobody was. */
  visit: string | null;
}

const number = z.coerce.number().int().nonnegative().optional();
const askedSchema = z
  .object({
    /** A time, or "visit" for when somebody was here before. */
    since: z.union([z.iso.datetime(), z.literal("visit")]).optional(),
    before: number,
    save: number,
    after: number,
    upTo: number,
  })
  .strict();

export async function planChangesRoute({
  req,
  url,
  service,
  send,
}: StudioRoute): Promise<boolean> {
  if (req.method !== "GET" || url.pathname !== "/api/plan-changes")
    return false;
  const asked = askedSchema.safeParse(Object.fromEntries(url.searchParams));
  if (!asked.success) throw new StudioError(400, "Say since when.");
  const store = await open(service.architecture),
    visit = here(service.root),
    { since: from, ...page } = asked.data,
    since = from === "visit" ? visit : from;
  return send({
    visit,
    // Nobody was here before: then nothing changed since.
    ...(store && since !== null
      ? planChanges(store.db, { since, ...page })
      : { items: [], names: {}, upTo: 0 }),
  } satisfies PlanChangesRead);
}
