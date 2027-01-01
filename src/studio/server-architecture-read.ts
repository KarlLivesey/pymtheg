// SPDX-License-Identifier: MIT
import { z } from "zod";
import {
  sourceContractRequestSchema,
  sourceTargetsSchema,
} from "../shared/source-contracts.js";
import { StudioError } from "./service.js";
import { estimateHistory } from "../architecture/history-estimate.js";
import { historyStatus } from "../architecture/history-status.js";
import { HistoryArchiveTooLarge } from "../architecture/history.js";
import { draftKeySchema } from "../architecture/draft.js";
import {
  object,
  body,
  abortOnClose,
  sendCheck,
  wholeNumber,
  type StudioRoute,
} from "./server-http.js";
import * as studio from "./service.js";
import * as queries from "./service-architecture-queries.js";
import * as sourceCatalogues from "./service-source-catalogue.js";
import { documentTitles } from "./service-search.js";
import { sourceContractDetail } from "./service-source-detail.js";
import { architectureHead } from "../architecture/access.js";
import { architectureRecordsPage } from "./service-architecture-records.js";
import { compareCatalogues } from "../architecture/catalogue-compare.js";
import { catalogueRevisions } from "../architecture/catalogue-compare.js";
import { architectureDocument } from "../architecture/store-document.js";
import { withVerificationRuns } from "../architecture/history-file.js";
import {
  codeLinkDifference,
  listCodeLinks,
} from "../architecture/code-links-list.js";
import { relinkHint } from "../architecture/code-links-resolve.js";
import { linkTargetDigest } from "../architecture/code-links-edit.js";
import {
  isLinkedWherePlanned,
  recordLinkProposal,
} from "../architecture/code-links-planned.js";
import {
  planCodeStatuses,
  PlanVersionError,
} from "../architecture/plan-versions-store.js";
import type {
  RecordCandidates,
  RecordCodeLinks,
} from "../shared/record-code-links.js";
import { linkCandidates } from "../architecture/code-links-candidates.js";
import { CodeLinkError } from "../architecture/code-links-types.js";
import { designFocus } from "./design-focus.js";
import { recordPickerPage } from "./service-record-picker.js";
import { askPlan } from "./plan-reader.js";
import { linkedDesigns, watchLinked } from "./design-known.js";
import { designsMark } from "./service-source-attention.js";
import { planShownStates } from "../architecture/plan-shown-state.js";
import {
  pastViews,
  planListViews,
  viewFilters,
  type PlanListView,
} from "../shared/plan-list.js";
import { designWaiting, lastPlan, studioOverview } from "./service-overview.js";
import { entitiesById, resolveTarget } from "./service-revision-index.js";

/** The questions that whoever looks is to answer. */
const planListBodySchema = z
  .object({ yours: z.array(z.string().max(200)).max(100_000).optional() })
  .strict();

const planId = (key: string) =>
  key.startsWith("plan:") && key.length > 5 && key.length <= 125;

/** So many causes of each sort, or so many of the records of one. */
const causesAsked = z.object({
  cause: z.string().default(""),
  limit: z.coerce.number().int().min(1).default(10),
});

// Architecture reads and source-contract queries. Runs before architectureWriteRoutes, which claims every other POST under /api/architecture/.
export async function architectureReadRoutes({
  req,
  res,
  url,
  service,
  send,
}: StudioRoute): Promise<boolean> {
  if (
    req.method === "GET" &&
    url.pathname === "/api/architecture/design-focus"
  ) {
    const id = url.searchParams.get("id") ?? "";
    const incoming = Number(url.searchParams.get("incoming") ?? 0);
    const outgoing = Number(url.searchParams.get("outgoing") ?? 0);
    if (
      !planId(id) ||
      ![incoming, outgoing].every((n) => Number.isSafeInteger(n) && n >= 0)
    )
      throw new StudioError(400, "Invalid design graph record or page");
    return send(
      await designFocus(service.architecture, id, incoming, outgoing),
    );
  }
  if (req.method === "GET" && url.pathname === "/api/architecture/plan-map") {
    const id = url.searchParams.get("record");
    if (id !== null && !planId(id))
      throw new StudioError(400, "Choose a record of the plan");
    return send(
      await askPlan(
        service,
        id === null ? { what: "map" } : { what: "ties", id },
        abortOnClose(res).signal,
      ),
    );
  }
  if (
    req.method === "GET" &&
    url.pathname === "/api/architecture/source-contracts"
  ) {
    const cancel = abortOnClose(res);
    return send(
      await sourceCatalogues.page(
        service.sources,
        {
          ...(url.searchParams.has("snapshotId")
            ? { snapshotId: url.searchParams.get("snapshotId")! }
            : {}),
          ...(url.searchParams.has("file")
            ? { file: url.searchParams.get("file")! }
            : {}),
          query: url.searchParams.get("q") ?? "",
          offset: Number(url.searchParams.get("offset") ?? 0),
          limit: Number(url.searchParams.get("limit") ?? 20),
          targets: url.searchParams.has("targets")
            ? sourceTargetsSchema.parse(
                JSON.parse(url.searchParams.get("targets")!),
              )
            : undefined,
        },
        cancel.signal,
      ),
    );
  }
  if (
    req.method === "POST" &&
    url.pathname === "/api/architecture/source-selection"
  ) {
    const data = await body(req);
    if (!object(data) || typeof data.snapshotId !== "string")
      throw new StudioError(400, "Choose a checked source snapshot.");
    return send(
      sourceCatalogues.selection(
        service.sources,
        data.snapshotId,
        sourceTargetsSchema.parse(data.targets),
      ),
    );
  }
  if (
    req.method === "POST" &&
    url.pathname === "/api/architecture/source-contract"
  ) {
    const parsed = sourceContractRequestSchema.safeParse(await body(req));
    if (!parsed.success)
      throw new StudioError(
        400,
        "Choose a source target and its checked snapshot",
      );
    const cancel = abortOnClose(res);
    return send(
      await sourceContractDetail(
        service.sources,
        service.architecture,
        parsed.data,
        cancel.signal,
      ),
    );
  }
  if (req.method === "GET" && url.pathname === "/api/architecture/draft") {
    const tab = draftKeySchema
      .optional()
      .safeParse(url.searchParams.get("tab") ?? undefined);
    if (!tab.success) throw new StudioError(400, "Invalid draft tab");
    return send(await studio.architectureDraft(service, tab.data));
  }
  if (req.method === "GET" && url.pathname === "/api/architecture") {
    // `summary=1`: counts instead of every record and relationship (Studio
    // pages records from records-page and looks them up by ID).
    return send(
      await queries.architectureOverview(
        service.architecture,
        url.searchParams.get("revision") ?? undefined,
        url.searchParams.get("summary") === "1",
        url.searchParams.get("load") === "1",
      ),
    );
  }
  if (req.method === "GET" && url.pathname === "/api/architecture/entities")
    return send(
      await entitiesById(
        service.architecture,
        url.searchParams.get("revision") ?? "",
        url.searchParams.getAll("id"),
      ),
    );
  if (req.method === "GET" && url.pathname === "/api/architecture/resolve")
    return send(
      await resolveTarget(
        service.architecture,
        url.searchParams.get("revision") ?? "",
        url.searchParams.get("target") ?? "",
      ),
    );
  if (
    req.method === "GET" &&
    url.pathname === "/api/architecture/review-history"
  )
    return send(
      await queries.branchReviewHistory(
        service.architecture,
        url.searchParams.get("revision") ?? "",
        Number(url.searchParams.get("offset") ?? 0),
        Number(url.searchParams.get("limit") ?? 20),
      ),
    );
  if (req.method === "GET" && url.pathname === "/api/architecture/withdrawals")
    return send(
      await queries.branchWithdrawalHistory(
        service.architecture,
        url.searchParams.get("id") ?? "",
        Number(url.searchParams.get("offset") ?? 0),
        Number(url.searchParams.get("limit") ?? 20),
      ),
    );
  if (req.method === "GET" && url.pathname === "/api/design-waiting")
    return send(await designWaiting(service, abortOnClose(res).signal));
  if (req.method === "GET" && url.pathname === "/api/last-plan")
    return send(await lastPlan(service, abortOnClose(res).signal));
  if (req.method === "GET" && url.pathname === "/api/overview")
    return send(await studioOverview(service, abortOnClose(res).signal));
  if (req.method === "GET" && url.pathname === "/api/architecture/work") {
    // One page of the issues (of one origin, when asked), with every
    // kind's count: the list is never sent whole.
    const cancel = abortOnClose(res);
    const origin = url.searchParams.get("origin") ?? undefined;
    if (origin !== undefined && origin !== "authored" && origin !== "imported")
      throw new StudioError(400, "origin must be authored or imported");
    const count = (name: string, fallback: number, max: number) => {
      const n = Number(url.searchParams.get(name) ?? fallback);
      if (!Number.isSafeInteger(n) || n < 0 || n > max)
        throw new StudioError(400, `${name} must be 0..${max}`);
      return n;
    };
    return sendCheck({ req, res, send }, (report) =>
      queries.architectureWorkPage(
        service.architecture,
        service.sources,
        url.searchParams.get("revision") ?? "",
        {
          origin,
          key: url.searchParams.get("key") ?? undefined,
          offset: count("offset", 0, Number.MAX_SAFE_INTEGER),
          limit: Math.max(1, count("limit", 100, 1000)),
        },
        cancel.signal,
        false,
        report,
      ),
    );
  }
  if (req.method === "GET" && url.pathname === "/api/architecture/search")
    return send(
      (
        await queries.searchArchitecturePage(
          service.architecture,
          url.searchParams.get("revision") ?? "",
          url.searchParams.get("q") ?? "",
        )
      ).matches,
    );
  if (
    req.method === "GET" &&
    url.pathname === "/api/architecture/document-titles"
  )
    return send(
      await documentTitles(
        service.architecture,
        url.searchParams.get("revision") ?? "",
        abortOnClose(res).signal,
      ),
    );
  if (
    req.method === "GET" &&
    url.pathname === "/api/architecture/documents-in-plan"
  )
    return send(
      Object.fromEntries(
        await askPlan(service, { what: "documents" }, abortOnClose(res).signal),
      ),
    );
  if (
    req.method === "GET" &&
    url.pathname === "/api/architecture/document-records"
  )
    return send(
      await askPlan(
        service,
        {
          what: "ofDocument",
          path: url.searchParams.get("path") ?? "",
          offset: wholeNumber(url, "offset", 0, Number.MAX_SAFE_INTEGER),
        },
        abortOnClose(res).signal,
      ),
    );
  if (
    req.method === "GET" &&
    url.pathname === "/api/architecture/documents-changed"
  )
    return send(
      Object.fromEntries(
        await askPlan(
          service,
          {
            what: "changedUnder",
            designs: await linkedDesigns(service.knowledge),
          },
          abortOnClose(res).signal,
        ),
      ),
    );
  if (req.method === "GET" && url.pathname === "/api/architecture/search-page")
    return send(
      await queries.searchArchitecturePage(
        service.architecture,
        url.searchParams.get("revision") ?? "",
        url.searchParams.get("q") ?? "",
        Number(url.searchParams.get("offset") ?? 0),
        Number(url.searchParams.get("limit") ?? 100),
      ),
    );
  if (req.method === "GET" && url.pathname === "/api/architecture/records") {
    const scope = url.searchParams.get("scope") ?? "targets";
    if (
      scope !== "plan" &&
      scope !== "planning" &&
      scope !== "functions" &&
      scope !== "targets"
    )
      throw new StudioError(
        400,
        "Choose the plan, planning, functions or targets scope",
      );
    const notInVersion = url.searchParams.get("notInVersion");
    return send(
      await recordPickerPage(service.architecture, {
        revision: url.searchParams.get("revision") ?? "",
        query: url.searchParams.get("q") ?? "",
        scope,
        exactFirst: url.searchParams.get("exactFirst") === "1",
        ...(notInVersion ? { notInVersion } : {}),
        exclude: url.searchParams.getAll("exclude"),
        offset: Number(url.searchParams.get("offset") ?? 0),
        limit: Number(url.searchParams.get("limit") ?? 20),
      }),
    );
  }
  if (req.method === "GET" && url.pathname === "/api/architecture/record")
    return send(
      await queries.architectureRecord(
        service.architecture,
        url.searchParams.get("revision") ?? "",
        url.searchParams.get("id") ?? "",
      ),
    );
  if (
    req.method === "GET" &&
    url.pathname === "/api/architecture/records-page"
  ) {
    // One page of the record browser, with code items' shown status.
    const cancel = abortOnClose(res);
    const param = (name: string) => url.searchParams.get(name) ?? undefined;
    const count = (name: string, fallback: number, max: number) => {
      const n = Number(url.searchParams.get(name) ?? fallback);
      if (!Number.isSafeInteger(n) || n < 0 || n > max)
        throw new StudioError(400, `${name} must be 0..${max}`);
      return n;
    };
    const statuses = await headCodeStatuses(service, param("revision"), {
      noSync: true,
      signal: cancel.signal,
    });
    return send(
      await architectureRecordsPage(
        service.architecture,
        param("revision"),
        statuses,
        {
          owner: param("owner"),
          kind: param("kind"),
          state: param("state"),
          conflicts: url.searchParams.get("conflicts") === "1",
          query: param("query"),
          offset: count("offset", 0, Number.MAX_SAFE_INTEGER),
          limit: Math.max(1, count("limit", 100, 1000)),
        },
      ),
    );
  }
  if (
    req.method === "GET" &&
    (url.pathname === "/api/architecture/plan-causes" ||
      url.pathname === "/api/architecture/cause-records")
  ) {
    // What needs attention, each cause once; or the records of one.
    const { signal } = abortOnClose(res),
      given = causesAsked.safeParse(Object.fromEntries(url.searchParams));
    if (!given.success) throw new StudioError(400, "Ask for a page of causes");
    if (!(await architectureHead(service.architecture))) return send(null);
    const designs = await linkedDesigns(service.knowledge),
      { cause, limit } = given.data;
    const answer = url.pathname.endsWith("-records")
      ? await askPlan(
          service,
          { what: "causeRecords", ask: { cause, limit, designs } },
          signal,
        )
      : await askPlan(
          service,
          { what: "causes", ask: { limit, designs } },
          signal,
        );
    if (!answer) return send(null);
    const { designs: read, ...found } = answer;
    if (read && designsMark(read) !== designs)
      watchLinked(service.knowledge, read);
    return send(found);
  }
  if (
    (req.method === "GET" || req.method === "POST") &&
    url.pathname === "/api/architecture/plan-list"
  ) {
    // Whose questions come first can be more than an address holds.
    const asked =
      req.method === "POST"
        ? planListBodySchema.safeParse(await body(req))
        : undefined;
    if (asked && !asked.success)
      throw new StudioError(400, "Say whose questions come first.");
    // One page of the plan's list, from the last code index.
    const cancel = abortOnClose(res);
    const param = (name: string) => url.searchParams.get(name) || undefined;
    const view = param("view") ?? "all";
    if (!planListViews.includes(view as PlanListView))
      throw new StudioError(400, "Show " + planListViews.join(", "));
    const number = (name: string, fallback: number, max: number) => {
      const n = Number(param(name) ?? fallback);
      if (!Number.isSafeInteger(n) || n < 0 || n > max)
        throw new StudioError(400, `${name} must be 0..${max}`);
      return n;
    };
    const head = await architectureHead(service.architecture);
    if (!head) return send(null);
    // What a view cannot do is refused, never left out of the answer.
    for (const name of [
      "state",
      "conflicts",
      "withoutCheck",
      "withoutQuestions",
    ] as const)
      if (param(name) && !viewFilters[view as PlanListView][name])
        throw new StudioError(400, `${view} is not filtered by ${name}`);
    const revision = param("revision");
    if (
      revision &&
      revision !== head &&
      !pastViews.includes(view as PlanListView)
    )
      throw new StudioError(
        400,
        `What was ${view} in an earlier version of the plan is not kept.`,
      );
    // What needs attention rests on the design files too: how those are is known
    // where they are watched, and there it is said which they are.
    const designs =
      view === "attention" ? await linkedDesigns(service.knowledge) : undefined;
    const answer = await askPlan(
      service,
      {
        what: "list",
        ask: {
          view: view as PlanListView,
          revision,
          query: param("query"),
          kind: param("kind"),
          owner: param("owner"),
          states: param("state") ? url.searchParams.getAll("state") : undefined,
          group: param("group"),
          conflicts: param("conflicts") === "1",
          withoutCheck: param("withoutCheck") === "1",
          withoutQuestions: param("withoutQuestions") === "1",
          yours: asked?.data.yours,
          withRoof: param("withRoof") === "1",
          withCauses: param("withCauses") === "1",
          designs,
          offset: number("offset", 0, Number.MAX_SAFE_INTEGER),
          limit: Math.max(1, number("limit", 100, 1000)),
        },
      },
      cancel.signal,
    );
    if (!answer) return send(null);
    const { designs: read, ...list } = answer;
    if (read && designsMark(read) !== designs)
      watchLinked(service.knowledge, read);
    return send(list);
  }
  if (
    req.method === "GET" &&
    (url.pathname === "/api/architecture/record-issues" ||
      url.pathname === "/api/architecture/record-in-version")
  )
    return send(
      await askPlan(
        service,
        {
          what: url.pathname.endsWith("-version") ? "version" : "issues",
          revision: url.searchParams.get("revision") || undefined,
          id: url.searchParams.get("id") ?? "",
          withFurther: url.searchParams.has("further"),
        },
        abortOnClose(res).signal,
      ),
    );
  if (
    req.method === "GET" &&
    url.pathname === "/api/architecture/code-status"
  ) {
    // Code items' shown status, from the last code index (never indexes,
    // never walks the project); or the shown state of the records named.
    const cancel = abortOnClose(res);
    const revision = url.searchParams.get("revision") || undefined;
    const options = { storedGraph: true, signal: cancel.signal } as const;
    const ids = url.searchParams.getAll("id");
    if (!ids.length)
      return send(await headCodeStatuses(service, revision, options));
    // An earlier revision shows what it recorded.
    const head = await architectureHead(service.architecture);
    return send(
      head && (!revision || revision === head)
        ? Object.fromEntries(
            (
              await planShownStates(
                { root: service.root, ...options },
                ids.map((id) => id.replace(/^plan:/, "")),
              )
            ).states,
          )
        : {},
    );
  }
  if (
    req.method === "GET" &&
    url.pathname === "/api/architecture/code-link-difference"
  ) {
    // Read-only, from the last code index, like the record's linked code.
    const cancel = abortOnClose(res);
    const result = await codeLinkDifference({
      root: service.root,
      link: url.searchParams.get("link") ?? "",
      noSync: true,
      signal: cancel.signal,
    });
    return send({
      available: result.available,
      reason: result.reason,
      rows: result.difference?.entries ?? [],
      complete: result.difference?.complete ?? true,
    });
  }
  if (
    req.method === "GET" &&
    url.pathname === "/api/architecture/code-links/candidates"
  ) {
    // Read-only, from the last code index: suggestions, never applied.
    const cancel = abortOnClose(res);
    const found = await linkCandidates({
      root: service.root,
      record: url.searchParams.get("record") ?? "",
      storedGraph: true,
      signal: cancel.signal,
    }).catch((error: unknown) => {
      // An unknown or ambiguous record is a bad request, not a crash.
      if (error instanceof CodeLinkError && error.code === "invalid-input")
        throw new StudioError(400, error.message);
      throw error;
    });
    const view: RecordCandidates = {
      clear: found.candidateRecords[0]?.clear ?? false,
      candidates: (found.candidateRecords[0]?.candidates ?? []).map((c) => ({
        ref: c.graphId,
        name: c.name,
        identity: c.identity,
        kind: c.kind,
        path: c.path,
        line: c.line ?? null,
        reason: c.reason ?? "",
      })),
    };
    return send(view);
  }
  if (req.method === "GET" && url.pathname === "/api/architecture/code-links") {
    // Read-only, from the last code index: Studio never indexes on a click.
    const cancel = abortOnClose(res);
    const listed = await listCodeLinks({
      root: service.root,
      includeSourceDigest: true,
      record: url.searchParams.get("record") ?? "",
      storedGraph: true,
      signal: cancel.signal,
    });
    const proposal = listed.links.length
      ? null
      : await recordLinkProposal({
          root: service.root,
          record: url.searchParams.get("record") ?? "",
          storedGraph: true,
          // The list just read checked the design folder for this request.
          designLoaded: true,
          signal: cancel.signal,
        });
    const proposed = proposal?.status === "proposed" ? proposal.symbol : null;
    const refs = listed.links.flatMap((r) => r.current?.graphId ?? []);
    const isWherePlanned =
      refs.length > 0 &&
      (await isLinkedWherePlanned({
        root: service.root,
        record: url.searchParams.get("record") ?? "",
        refs,
        storedGraph: true,
        designLoaded: true,
        signal: cancel.signal,
      }));
    const view: RecordCodeLinks = {
      proposal: proposal && {
        status: proposal.status,
        reason: proposal.reason,
        ref: proposed?.graphId ?? null,
        name: proposed?.identity ?? null,
        kind: proposed?.kind ?? null,
        path: proposed?.path ?? null,
        line: proposed?.line ?? null,
      },
      links: listed.links.map((r) => ({
        id: r.link.id,
        ref: r.current?.graphId ?? null,
        target: linkTargetDigest(r.link),
        sourceDigest: r.sourceDigest ?? null,
        state: r.state,
        recordChanged: r.recordChanged ?? false,
        // Disambiguate missing methods and overloads when choosing a replacement.
        name:
          r.state === "missing"
            ? r.link.symbol.identity +
              ((r.link.symbol.siblings ?? 1) > 1
                ? ` (#${r.link.symbol.ordinal + 1})`
                : "")
            : (r.current?.name ?? r.link.symbol.name),
        kind: r.current?.kind ?? r.link.symbol.kind,
        path: r.current?.path ?? r.link.symbol.path,
        line: r.current?.line ?? null,
        message: r.message.replace(relinkHint, ""),
      })),
      isWherePlanned,
      staleFiles: listed.graph.staleFiles.length,
      complete: listed.graph.complete,
    };
    return send(view);
  }
  if (req.method === "GET" && url.pathname === "/api/architecture/revisions")
    return send(
      await queries.architectureRevisionPage(
        service.architecture,
        Number(url.searchParams.get("offset") ?? 0),
        Math.min(Number(url.searchParams.get("limit") ?? 100), 500),
        url.searchParams.get("q") ?? "",
      ),
    );
  // Revisions of one catalogue: the others, and a paged comparison.
  if (
    req.method === "GET" &&
    url.pathname === "/api/architecture/catalogue-revisions"
  )
    return send({
      revisions: await catalogueRevisions(
        service.architecture,
        url.searchParams.get("revision") ?? "",
        url.searchParams.get("path") ?? "",
      ),
    });
  if (
    req.method === "GET" &&
    url.pathname === "/api/architecture/catalogue-compare"
  )
    return send(
      await compareCatalogues(
        service.architecture,
        url.searchParams.get("revision") ?? "",
        url.searchParams.get("from") ?? "",
        url.searchParams.get("to") ?? "",
        Math.max(0, Number(url.searchParams.get("offset") ?? 0) || 0),
        Math.min(
          100,
          Math.max(1, Number(url.searchParams.get("limit") ?? 50) || 50),
        ),
      ),
    );
  if (req.method === "GET" && url.pathname === "/api/architecture/document")
    return send(
      await architectureDocument(
        service.architecture,
        url.searchParams.get("revision") ?? "",
        url.searchParams.get("path") ?? "",
      ),
    );
  if (
    req.method === "GET" &&
    url.pathname === "/api/architecture/attachments"
  ) {
    const revision = url.searchParams.get("revision") ?? "";
    return send(
      url.searchParams.get("summary") === "1"
        ? {
            count: await queries.architectureAttachmentCount(
              service.architecture,
              revision,
            ),
          }
        : await queries.architectureAttachments(service.architecture, revision),
    );
  }
  if (req.method === "GET" && url.pathname === "/api/architecture/attachment")
    return send(
      await queries.architectureAttachmentPage(
        service.architecture,
        url.searchParams.get("revision") ?? "",
        url.searchParams.get("path") ?? "",
        url.searchParams.get("source") ?? undefined,
        Math.max(0, Number(url.searchParams.get("offset") ?? 0) || 0),
      ),
    );
  if (
    req.method === "GET" &&
    (url.pathname === "/api/architecture/history-compression" ||
      url.pathname === "/api/architecture/history-prune-preview")
  ) {
    let keep: number | undefined;
    if (url.pathname === "/api/architecture/history-prune-preview") {
      keep = Number(url.searchParams.get("keep"));
      if (!Number.isSafeInteger(keep) || keep < 1)
        throw new StudioError(
          400,
          "Choose a positive number of revisions to keep.",
        );
    }
    const cancel = abortOnClose(res);
    return sendCheck({ req, res, send }, (report) =>
      estimateHistory(service.architecture, cancel.signal, report, keep),
    );
  }
  // Let the user retry a busy database without holding up other requests.
  if (
    req.method === "GET" &&
    url.pathname === "/api/architecture/history-status"
  )
    return send(await historyStatus(service.root, 0));
  if (req.method === "GET" && url.pathname === "/api/architecture/history") {
    const history = await studio.storageHooks
      .exportArchitectureHistory(service)
      .catch((error: unknown) => {
        if (error instanceof HistoryArchiveTooLarge)
          throw new StudioError(
            413,
            error.message +
              " Export an individual revision from the selected snapshot instead. Whole-history export has no revision-subset option; existing history is preserved.",
          );
        throw error;
      });
    return send(
      (await withVerificationRuns(service.architecture, history, false))
        .archive,
    );
  }
  if (req.method === "GET" && url.pathname === "/api/architecture/export")
    return send(
      await queries.exportArchitecture(
        service.architecture,
        url.searchParams.get("revision") ?? "",
      ),
    );
  return false;
}

/** Code items' shown status (from their code links) for `revision` when it
 * is the head the statuses were read at, or no revision was named; an
 * earlier revision shows the status it stored, as MCP's reads do. */
export async function headCodeStatuses(
  service: studio.StudioService,
  revision: string | undefined,
  options: { noSync?: true; storedGraph?: true; signal: AbortSignal },
): Promise<Record<string, string>> {
  try {
    const read = await planCodeStatuses({ root: service.root, ...options });
    return !revision || revision === read.revision ? read.statuses : {};
  } catch (error) {
    if (error instanceof PlanVersionError && error.code === "no-plan")
      return {};
    throw error;
  }
}
