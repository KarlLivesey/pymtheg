// SPDX-License-Identifier: MIT
/** Plan versions in Studio: status and drift reads, and version changes.
 * Reads use the last code index (Studio never indexes on a click); the
 * answer names stale files so the page can say built-ness may be behind. */
import { answerOf, doneOnce, sentOnce } from "./done-once.js";
import { personInStudio } from "../architecture/recent-saves.js";
import { z } from "zod";
import { planDrift } from "../architecture/plan-drift.js";
import { planBuildOrder } from "../architecture/plan-next.js";
import { driftTitles } from "../architecture/drift-titles.js";
import {
  changeReview,
  removeReview,
  reviewStatus,
  reviewScore,
} from "../architecture/review-gate-store.js";
import { isReviewRead, reviewInputSchema } from "../mcp/plan-reviews.js";
import { removePlanRecord } from "../architecture/plan-remove.js";
import {
  changePlanVersion,
  planVersionStatus,
  CodeBehind,
  PlanVersionError,
  type PlanVersionChange,
} from "../architecture/plan-versions-store.js";
import {
  hasPlanVersionTables,
  openVersion,
} from "../architecture/plan-versions-table.js";
import { open } from "../architecture/access.js";
import type { OpenVersion } from "../shared/plan-list.js";
import { StudioError } from "./service.js";
import type { AutoSyncStatus } from "../graph/auto-sync.js";
import { remarksElsewhere } from "./elsewhere-look.js";
import { askPlan, standsSoon } from "./plan-reader.js";
import { abortOnClose, body, type StudioRoute } from "./server-http.js";

const name = z.string().min(1).max(60);
// The open version the page showed: a change is refused when it is not open now.
const expectedVersion = name.optional();
const text = (max: number) => z.string().max(max).optional();
/** A design document whose headings are planned as records, as the CLI's
 * `--from-document` and MCP's `fromDocument` do (plan-from-document.ts). */
const fromDocument = z.string().min(1).max(4096).optional();
/** The revision the page showed the document at: a document changed since
 * is refused (409), as an edit begun from it would be. */
const fromDocumentRevision = z.string().min(1).max(128).optional();
const changeSchema = z.discriminatedUnion("action", [
  z
    .object({
      action: z.literal("start"),
      id: name,
      title: text(240),
      note: text(10000),
      fromDocument,
      fromDocumentRevision,
    })
    .strict(),
  z
    .object({
      action: z.literal("plan"),
      items: z
        .array(
          z
            .object({
              item: z.string().min(1).max(120),
              group: text(120),
              expectedHash: z
                .string()
                .regex(/^[0-9a-f]{64}$/)
                .optional(),
              // The entry as the page showed it; null: not in the version.
              expectedEntry: z.string().min(1).max(64).nullable().optional(),
            })
            .strict(),
        )
        .min(1)
        .max(200)
        .optional(),
      fromDocument,
      fromDocumentRevision,
      expectedVersion,
      once: sentOnce.optional(),
    })
    .strict(),
  z
    .object({
      action: z.enum(["drop", "carry", "replan", "disable", "select"]),
      item: z.string().min(1).max(120),
      reason: text(4000),
      expectedVersion,
      // The entry as the page showed it: a changed entry is kept.
      expectedEntry: z.string().min(1).max(64).optional(),
      // The answer names the entry as saved, for a page that offers undo.
      includeSavedEntry: z.boolean().optional(),
    })
    .strict(),
  z
    .object({
      action: z.literal("finish"),
      next: z
        .object({ id: name, title: text(240), note: text(10000) })
        .strict(),
      // What becomes of the records that are not done, and why.
      rest: z.enum(["carry", "drop"]).optional(),
      reason: text(4000),
      expectedVersion,
      // Every entry as the page showed it: a changed version is kept.
      expectedEntries: z.string().min(1).max(64).optional(),
    })
    .strict(),
]);

/** Plan-version refusals keep their code; a refusal is a conflict or bad
 * input, never a crash. Every route that changes plan versions maps them. */
export function planVersionStudioError(error: unknown): unknown {
  if (!(error instanceof PlanVersionError)) return error;
  const conflict = [
    "conflict",
    "version-changed",
    "entry-changed",
    "unfinished-items",
    "version-open",
    "version-exists",
    "no-open-version",
    "record-in-use",
    "record-conflict",
    "graph-not-current",
  ].includes(error.code);
  return new StudioError(
    error.code === "no-plan" ? 404 : conflict ? 409 : 400,
    error.message,
  );
}

/** Why a version was not finished, for whoever pressed the button. */
function finishRefused(error: unknown): unknown {
  if (!(error instanceof PlanVersionError)) return error;
  if (error instanceof CodeBehind)
    return new StudioError(
      409,
      "Files changed since the code was last read, so it is not known what is built. Read it again, then finish.",
      { conflict: "code-behind" },
    );
  switch (error.code) {
    case "graph-not-current": {
      const more = error.items.length > 3 ? " and others" : "";
      return new StudioError(
        409,
        `The code of ${error.items.slice(0, 3).join(", ")}${more} could not be checked, so it cannot be kept as built. Read the code again, or link it anew, then finish.`,
        { conflict: "code-behind" },
      );
    }
    case "entry-changed":
    case "version-changed":
    case "unfinished-items":
      return new StudioError(
        409,
        "The version changed meanwhile, so it was not finished. It is shown as it is now: look at it, then finish.",
      );
    default:
      return error;
  }
}

/** The plan-versions routes. With auto-sync watching and nothing pending
 * there is nothing stale to report, so reads use the graph as indexed
 * instead of walking and hashing the project; otherwise they check files
 * and report what changed since the graph was synced. */
export function planVersionRoutes(
  autoSync: () => Promise<AutoSyncStatus> = () =>
    Promise.resolve({ mode: "off", pending: false }),
) {
  return async function planVersionRoute({
    req,
    res,
    url,
    service,
    send,
  }: StudioRoute): Promise<boolean> {
    if (!url.pathname.startsWith("/api/plan-versions")) return false;
    const cancel = abortOnClose(res);
    const auto = await autoSync();
    const current =
      (auto.mode === "watching" || auto.mode === "reading") && !auto.pending;
    const options = {
      root: service.root,
      ...(current ? { storedGraph: true } : { noSync: true }),
      signal: cancel.signal,
    };
    try {
      if (req.method === "GET" && url.pathname === "/api/plan-versions") {
        const status = await planVersionStatus({
          ...options,
          includeFilterDigest: true,
          toBuildOnly: url.searchParams.get("toBuildOnly") === "true",
          ...(url.searchParams.get("version")
            ? { version: url.searchParams.get("version")! }
            : {}),
          // A page of the version's items: "Show more" asks for the next.
          ...(url.searchParams.has("offset")
            ? { offset: Number(url.searchParams.get("offset")) }
            : {}),
        });
        const { version } = status;
        if (version?.status !== "open" || !version.items.length)
          return send(status);
        // A finished version tells how it ended; the open one how all stands.
        // Its table does not wait for that, but for who asks for it (`stands`).
        const ids = version.items.map(({ record }) => record);
        const stand = url.searchParams.has("stands")
          ? await askPlan(service, { what: "stands", ids }, cancel.signal)
          : await standsSoon(service, ids, cancel.signal);
        if (!stand)
          return send({
            ...status,
            version: { ...version, isStateToCome: true },
          });
        return send({
          ...status,
          version: {
            ...version,
            items: version.items.map((one) => {
              const { drift, waitsForAnswers } = stand[one.record] ?? {};
              return {
                ...one,
                ...(drift ? { drift } : {}),
                ...(waitsForAnswers ? { waitsForAnswers } : {}),
              };
            }),
          },
        });
      }
      if (req.method === "GET" && url.pathname === "/api/plan-versions/open") {
        const store = await open(service.architecture);
        const version =
          store && hasPlanVersionTables(store.db)
            ? openVersion(store.db)
            : undefined;
        return send({
          version: version ? { id: version.id, title: version.title } : null,
        } satisfies OpenVersion);
      }
      // What is said beside records of other worktrees: asked for once what
      // is next is shown.
      if (
        req.method === "GET" &&
        url.pathname === "/api/plan-versions/elsewhere"
      )
        return send(await remarksElsewhere(service, options.signal));
      // What to build next, in build order (one page).
      if (req.method === "GET" && url.pathname === "/api/plan-versions/next") {
        const readiness = url.searchParams.get("readiness");
        if (
          readiness !== null &&
          readiness !== "ready" &&
          readiness !== "waiting"
        )
          throw new StudioError(
            400,
            "Choose ready or waiting, or omit readiness for all work.",
          );
        return send(
          await planBuildOrder({
            startFirst: true,
            ...options,
            includeOrderDigest: true,
            ...(readiness ? { readiness } : {}),
            limit: 20,
            ...(url.searchParams.has("offset")
              ? { offset: Number(url.searchParams.get("offset")) || 0 }
              : {}),
          }),
        );
      }
      // Design review gates: each one's targets and how many are accepted.
      if (req.method === "GET" && url.pathname === "/api/plan-versions/reviews")
        return send(await reviewStatus({ ...options, checkSources: true }));
      if (
        req.method === "GET" &&
        url.pathname === "/api/plan-versions/review-score"
      ) {
        const query = z
          .object({
            revision: z.string().min(1).max(128),
            path: z.string().min(1).max(4096),
            target: z.string().min(1).max(120),
            index: z.union([
              z.literal("decision"),
              z
                .string()
                .regex(/^\d+$/)
                .transform(Number)
                .pipe(z.number().int().nonnegative()),
            ]),
          })
          .safeParse(Object.fromEntries(url.searchParams));
        if (!query.success)
          throw new StudioError(400, "Choose a review score.");
        return send(await reviewScore({ ...options, ...query.data }));
      }
      // A gate added, edited or removed, a reviewer's scores for one
      // target, or a new round after the design under review changed: the
      // same review changes as MCP's plan_versions review.
      if (
        req.method === "POST" &&
        url.pathname === "/api/plan-versions/reviews"
      ) {
        const parsed = reviewInputSchema.safeParse(await body(req));
        if (!parsed.success || isReviewRead(parsed.data))
          throw new StudioError(
            400,
            parsed.success
              ? "Choose a review change."
              : `Invalid review change: ${parsed.error.issues
                  .slice(0, 3)
                  .map((i) => `${i.path.join(".")}: ${i.message}`)
                  .join("; ")}`,
          );
        const write = {
          ...options,
          access: service.architecture,
          source: personInStudio,
        };
        if (parsed.data.op === "remove")
          return send(
            await removeReview({
              ...write,
              id: parsed.data.gate,
              expectedGateHash: parsed.data.expectedGateHash,
            }),
          );
        const { gate: id, ...rest } = parsed.data;
        return send(await changeReview({ ...write, change: { ...rest, id } }));
      }
      if (req.method === "GET" && url.pathname === "/api/plan-versions/drift") {
        const drift = await planDrift({
          ...options,
          includeSourceIds: true,
          offset: Number(url.searchParams.get("offset") ?? 0),
        });
        return send({
          ...drift,
          titles: await driftTitles(options.root, [
            ...drift.unplanned,
            ...drift.missing,
            ...drift.unconfirmed,
          ]),
        });
      }
      if (
        req.method === "POST" &&
        url.pathname === "/api/plan-versions/remove-record"
      ) {
        const parsed = z
          .object({
            item: z.string().min(1).max(120),
            // The record's content hash as the page showed it.
            expectedHash: z.string().min(1).max(128).optional(),
            // Its entry in the open version as it was then; null for none.
            expectedEntry: z.string().min(1).max(64).nullable().optional(),
          })
          .strict()
          .safeParse(await body(req));
        if (!parsed.success)
          throw new StudioError(400, "Choose a planning record to remove.");
        return send(
          await removePlanRecord({
            ...options,
            item: parsed.data.item,
            ...(parsed.data.expectedHash
              ? { expectedHash: parsed.data.expectedHash }
              : {}),
            ...(parsed.data.expectedEntry !== undefined
              ? { expectedEntry: parsed.data.expectedEntry }
              : {}),
            access: service.architecture,
            source: personInStudio,
          }),
        );
      }
      if (req.method === "POST" && url.pathname === "/api/plan-versions") {
        const parsed = changeSchema.safeParse(await body(req));
        if (
          !parsed.success ||
          (parsed.data.action === "plan" &&
            !parsed.data.items &&
            !parsed.data.fromDocument)
        )
          throw new StudioError(400, "Choose a valid plan-version change.");
        const { once, ...asked } = { once: undefined, ...parsed.data };
        const change = Object.fromEntries(
          Object.entries({
            ...asked,
            // Planning only a document's headings plans no other record.
            ...(parsed.data.action === "plan"
              ? { items: parsed.data.items ?? [] }
              : {}),
          }).filter(([, v]) => v !== undefined),
        ) as PlanVersionChange;
        const save = (more: { includeEntered?: true; signal?: AbortSignal }) =>
          changePlanVersion({
            ...options,
            ...change,
            ...more,
            access: service.architecture,
            source: personInStudio,
          }).catch((error: unknown) => {
            throw change.action === "finish" ? finishRefused(error) : error;
          });
        if (!once) return send(await save({}));
        // It goes on when the page is left: its answer is asked for again.
        return send(
          answerOf(
            await doneOnce(service, once, async () => {
              const { entered } = await save({
                includeEntered: true,
                signal: new AbortController().signal,
              });
              return { entered };
            }),
          ),
        );
      }
    } catch (error) {
      throw planVersionStudioError(error);
    }
    return false;
  };
}
