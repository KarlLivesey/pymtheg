// SPDX-License-Identifier: MIT
/** What changed in the plan since a time, for its history. What is a change and
 * how it is read, is architecture/plan-changes.ts. */
import { z } from "zod";
import { open } from "../architecture/access.js";
import type { PlanChanges, RecordHistory } from "../shared/plan-changes.js";
import type { PlanCompared } from "../shared/plan-compared.js";
import { askPlan } from "./plan-reader.js";
import { abortOnClose, type StudioRoute } from "./server-http.js";
import { StudioError } from "./service.js";
import { here } from "./visit.js";

export interface PlanChangesRead extends PlanChanges {
  /** When somebody was here before, as on Home; null where nobody was. */
  visit: string | null;
}

/** What changed in the documents since somebody was here before. */
export interface DocumentsSinceVisit {
  /** When that was; null where nobody was. */
  visit: string | null;
  /** Null where there is no version of the plan from then, or no other. */
  documents: PlanCompared["documents"] | null;
}

const number = z.coerce.number().int().nonnegative().optional();
const askedSchema = z
  .object({
    /** A time, or "visit" for when somebody was here before. */
    since: z.union([z.iso.datetime(), z.literal("visit")]).optional(),
    /** Or what was saved after this version of the plan. */
    sinceSave: z.string().min(1).max(200).optional(),
    before: number,
    save: number,
    after: number,
    upTo: number,
    /** No lines, but the names of so many records. */
    first: z.coerce.number().int().min(1).max(40).optional(),
  })
  .strict();
const never = "9999-01-01T00:00:00.000Z";
const recordSchema = askedSchema
  .pick({ since: true, before: true })
  .extend({
    id: z.string().min(1).max(200),
    upToVersion: z.string().min(1).max(200).optional(),
  })
  .strict();
const comparedSchema = z
  .object({
    current: z.string().min(1).max(200),
    /** Else the plan of today. */
    previous: z.string().min(1).max(200).optional(),
    /** Only what is different in the documents. */
    only: z.literal("documents").optional(),
  })
  .strict();
const backSchema = z.object({ to: z.string().min(1).max(200) }).strict();

export async function planChangesRoute({
  req,
  res,
  url,
  service,
  send,
}: StudioRoute): Promise<boolean> {
  const what =
    /^\/api\/plan-changes(\/record|\/back|\/compared|\/documents)?$/.exec(
      url.pathname,
    );
  if (req.method !== "GET" || !what) return false;
  const given = Object.fromEntries(url.searchParams),
    isThere = !!(await open(service.architecture)),
    { signal } = abortOnClose(res);
  /** Without a time there it is all time; nobody was here before: no time. */
  const timeOf = (since: string | undefined) => {
    const visit = here(service.root);
    return { visit, since: since === "visit" ? visit : since };
  };
  if (what[1] === "/documents") {
    const { visit } = timeOf("visit"),
      ask = { what: "documentsSince", time: visit ?? "" } as const,
      found =
        isThere && visit ? await askPlan(service, ask, signal) : undefined;
    return send({
      visit,
      documents: found?.documents ?? null,
    } satisfies DocumentsSinceVisit);
  }
  if (what[1] === "/back") {
    const { to } = read(backSchema, given),
      found =
        isThere &&
        (await askPlan(service, { what: "takenBack", save: to }, signal));
    if (!found) throw new StudioError(404, "This version is not in the plan.");
    return send(found);
  }
  if (what[1] === "/compared") {
    const { only, ...versions } = read(comparedSchema, given),
      ask = { ...versions, withRecords: !only },
      found =
        isThere && (await askPlan(service, { what: "compared", ask }, signal));
    if (!found) throw new StudioError(404, "This version is not in the plan.");
    return send(found);
  }
  if (what[1] === "/record") {
    const { id, before, upToVersion, since: from } = read(recordSchema, given),
      { since } = timeOf(from);
    return send(
      isThere
        ? await askPlan(
            service,
            {
              what: "changesOf",
              id,
              // A time that is none holds no change.
              ask: {
                before,
                upToVersion,
                since: since === null ? never : since,
              },
            },
            signal,
          )
        : ({ steps: [], names: {} } satisfies RecordHistory),
    );
  }
  const { since: from, ...page } = read(askedSchema, given),
    { visit, since } = timeOf(from);
  return send({
    visit,
    // Nobody was here before: then nothing changed since.
    ...(isThere && since !== null
      ? await askPlan(
          service,
          { what: "changes", ask: { since, ...page } },
          signal,
        )
      : { items: [], names: {}, upTo: 0 }),
  } satisfies PlanChangesRead);
}

function read<T>(schema: z.ZodType<T>, given: unknown): T {
  const asked = schema.safeParse(given);
  if (!asked.success) throw new StudioError(400, "Say since when, or of what.");
  return asked.data;
}
