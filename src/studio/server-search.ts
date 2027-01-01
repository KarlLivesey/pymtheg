// SPDX-License-Identifier: MIT
// The search over everything over HTTP. The page asks for each kind by
// itself, so none waits for a slower one, and drops the request at the next
// letter, which ends the search here too.
import type { AutoSyncStatus } from "../graph/auto-sync.js";
import {
  searchedKinds,
  type FoundInCode,
  type FoundRecord,
  type SearchedKind,
} from "../shared/search-found.js";
import { maxSearchLength } from "../shared/search-match.js";
import type { SearchHit } from "./code-graph-detail.js";
import { readCodeGraph, type CodeGraphJobs } from "./code-graph-jobs.js";
import { StudioError } from "./errors.js";
import { askPlan, standsSoon } from "./plan-reader.js";
import { abortOnClose, type StudioRoute } from "./server-http.js";
import type { StudioService } from "./service.js";
import {
  namedRecords,
  searchDeclarations,
  searchDocuments,
  searchRecords,
} from "./service-search.js";

export function searchRoutes(
  jobs: CodeGraphJobs,
  autoSync: () => Promise<AutoSyncStatus>,
  /** An index asked for in Studio is being made. */
  indexing: () => boolean,
) {
  const inCode = async (
    text: string,
    under: string,
    signal: AbortSignal,
  ): Promise<FoundInCode> => {
    const updating = indexing() || (await autoSync()).pending;
    const hits = text
      ? await readCodeGraph(
          jobs,
          { op: "search", text, scope: "everywhere", path: under },
          signal,
        )
      : await readCodeGraph(jobs, { op: "status", existsOnly: true }, signal);
    const exists = !(
      hits &&
      typeof hits === "object" &&
      "indexExists" in hits &&
      !hits.indexExists
    );
    const found = Array.isArray(hits) ? (hits as SearchHit[]) : [];
    return {
      items: found.map(
        ({
          node,
          name,
          kind,
          file,
          noteExcerpt,
          placed,
          similar,
          at,
          notRead,
          byPlace,
        }) => ({
          ...(node.type === "symbol" ? { id: node.id } : {}),
          name,
          kind: kind.replace(/, note mentions it$/, ""),
          file,
          ...(placed ? { exact: true as const } : {}),
          ...(similar ? { similar } : {}),
          ...(notRead ? { notRead } : {}),
          ...(byPlace ? { byPlace } : {}),
          // Without the column, as "Copy location" gives it.
          ...((byPlace || placed) && at ? { at: at.replace(/:\d+$/, "") } : {}),
          ...(noteExcerpt === undefined ? {} : { text: noteExcerpt }),
        }),
      ),
      more: found.some((hit) => hit.moreMatches),
      index: updating ? "updating" : exists ? "current" : "none",
    };
  };
  return async ({ req, res, url, service, send }: StudioRoute) => {
    if (req.method !== "GET" || url.pathname !== "/api/search") return false;
    const kind = url.searchParams.get("in") as SearchedKind;
    // No name holds this letter, and a database reads text only up to it.
    const query = (url.searchParams.get("q") ?? "").replaceAll("\0", " ");
    const ids = url.searchParams.getAll("id");
    if (!searchedKinds.includes(kind))
      throw new StudioError(400, "Search in " + searchedKinds.join(", "));
    if (query.length > maxSearchLength)
      throw new StudioError(
        400,
        `Search for at most ${maxSearchLength} characters`,
      );
    if (ids.length > 20)
      throw new StudioError(400, "Ask for at most 20 records");
    const { signal } = abortOnClose(res);
    const { architecture, sources } = service;
    switch (kind) {
      case "records": {
        const outside = url.searchParams.get("notInVersion") ?? undefined;
        // Before a word is typed: what there is to add.
        if (outside !== undefined && !ids.length && !query.trim())
          return send(
            await askPlan(
              service,
              { what: "outside", version: outside },
              signal,
            ),
          );
        const found = await (ids.length
          ? namedRecords(architecture, ids)
          : searchRecords(architecture, query, signal, outside));
        signal.throwIfAborted();
        return send({
          ...found,
          ...(await withStands(service, found.items, !!ids.length, signal)),
        });
      }
      case "documents":
        return send(await searchDocuments(architecture, query, signal));
      case "designs":
        return send(await searchDeclarations(sources, query, signal));
      case "code": {
        const found = await inCode(
          query.trim(),
          url.searchParams.get("under") ?? "",
          signal,
        );
        return signal.aborted || send(found);
      }
    }
  };
}

/** Each record as the plan's list shows how it stands. What was typed is
 * answered without that where it would take seconds (`isStateToCome`); who
 * names the records waits for it. */
async function withStands(
  service: StudioService,
  records: FoundRecord[],
  isNamed: boolean,
  signal: AbortSignal,
): Promise<{ items: FoundRecord[]; isStateToCome?: true }> {
  if (!records.length) return { items: records };
  const ids = records.map(({ id }) => id);
  const stand = await (isNamed
    ? askPlan(service, { what: "stands", ids }, signal)
    : standsSoon(service, ids, signal));
  if (!stand)
    return {
      items: records.map((record) =>
        record.id.startsWith("plan:") ? { ...record, status: "" } : record,
      ),
      isStateToCome: true,
    };
  return {
    items: records.map((record) => {
      const {
        state = record.status,
        drift,
        waitsForAnswers,
      } = stand[record.id] ?? {};
      return {
        ...record,
        status: state,
        ...(drift ? { drift } : {}),
        ...(waitsForAnswers ? { waitsForAnswers } : {}),
      };
    }),
  };
}
