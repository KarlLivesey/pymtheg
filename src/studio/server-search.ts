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
import { headCodeStatuses } from "./server-architecture-read.js";
import { abortOnClose, type StudioRoute } from "./server-http.js";
import type { StudioService } from "./service.js";
import { shownStates } from "./service-plan-list.js";
import { revisionView } from "./service-revision-index.js";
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
    signal: AbortSignal,
  ): Promise<FoundInCode> => {
    const updating = indexing() || (await autoSync()).pending;
    const hits = text
      ? await readCodeGraph(
          jobs,
          { op: "search", text, scope: "everywhere", path: "" },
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
      items: found.map(({ node, name, kind, file, noteExcerpt, placed }) => ({
        ...(node.type === "symbol" ? { id: node.id } : {}),
        name,
        kind: kind.replace(/, note mentions it$/, ""),
        file,
        ...(placed ? { exact: true as const } : {}),
        ...(noteExcerpt === undefined ? {} : { text: noteExcerpt }),
      })),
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
        const found = await (ids.length
          ? namedRecords(architecture, ids)
          : searchRecords(architecture, query, signal));
        signal.throwIfAborted();
        return send({
          ...found,
          items: await withShownStatus(service, found.items, signal),
        });
      }
      case "documents":
        return send(await searchDocuments(architecture, query, signal));
      case "designs":
        return send(await searchDeclarations(sources, query, signal));
      case "code": {
        const found = await inCode(query.trim(), signal);
        return signal.aborted || send(found);
      }
    }
  };
}

/** Each record's state as the plan's list shows it. */
async function withShownStatus(
  service: StudioService,
  records: FoundRecord[],
  signal: AbortSignal,
) {
  if (!records.length) return records;
  const read = await revisionView(service.architecture);
  if (!read) return records;
  const statuses = await shownStates(
    read,
    () => headCodeStatuses(service, undefined, { noSync: true, signal }),
    { root: service.root, storedGraph: true, signal },
  );
  return records.map((record) => {
    const id = record.id.replace(/^plan:/, "");
    return {
      ...record,
      status: Object.hasOwn(statuses, id) ? statuses[id]! : record.status,
    };
  });
}
