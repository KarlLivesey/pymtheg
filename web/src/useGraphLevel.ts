// SPDX-License-Identifier: MIT
import { useEffect, useMemo, useState } from "react";
import type { AutoSyncStatus } from "../../src/graph/auto-sync";
import { matchesFilePage } from "../../src/shared/graph-pages";
import type { FileView } from "../../src/studio/code-graph";
import type {
  FolderLinks,
  FolderNodes,
} from "../../src/studio/code-graph-folders";
import type { FocusView } from "../../src/studio/code-graph-focus";
import type { FolderView, Level, LevelData } from "./code-graph-draw";
import { ApiError, readUntilAnswered } from "./api";

/** Nodes and links arrive separately. A write during either read invalidates it. */
type FolderRead<T> = T & { snapshot: string | null };

interface Status {
  indexExists: boolean;
  /** The first index has not finished: no link has a target yet. */
  syntaxOnly?: boolean;
  autoSync?: AutoSyncStatus;
  firstProblem?: string;
  counts?: {
    files: number;
    symbols: number;
    links: number;
    failed: number;
    partial: number;
  };
}

/** A folder chain can point somewhere new even when its first segment
 * (the node ID) is unchanged. Never carry links across that change. */
function sameChildren(a: FolderNodes, b: FolderNodes) {
  return (
    a.dir === b.dir &&
    a.page === b.page &&
    a.more === b.more &&
    a.nodes.length === b.nodes.length &&
    a.nodes.every((node, i) => {
      const next = b.nodes[i]!;
      return (
        node.id === next.id &&
        node.path === next.path &&
        node.type === next.type
      );
    })
  );
}

/** Load the current level once an index exists. Retrying a failed read
 * keeps the user's location, selection and open planning forms. */
export function useGraphLevel(
  level: Level,
  codeChanges: number,
  /** The level itself is wanted, and not only how the index is. */
  isWanted: boolean,
) {
  const [status, setStatus] = useState<
    (Status & { codeChanges: number }) | null
  >(null);
  const [statusTick, setStatusTick] = useState(0);
  const [levelTick, setLevelTick] = useState(0);
  const levelKey = JSON.stringify(level);
  const [loaded, setLoaded] = useState<{
    key: string;
    data: LevelData;
    codeChanges?: number;
    refreshingLinks?: boolean;
  } | null>(null);
  const file =
    level.type === "file" &&
    loaded &&
    "symbols" in loaded.data &&
    loaded.data.path === level.path
      ? loaded.data
      : null;
  // Keep the jump's anchor in history. A reindex can move it to another
  // page, so keep the drawing mounted but ask again on a new revision.
  const page =
    level.type === "file" && file && matchesFilePage(file, level) ? file : null;
  const reuseFile = page !== null && loaded?.codeChanges === codeChanges;
  const planItem = level.type === "plan" ? level.item : null;
  const data = useMemo<LevelData | null>(
    () =>
      planItem !== null
        ? { planItem }
        : loaded?.key === levelKey
          ? loaded.data
          : page,
    [planItem, loaded, levelKey, page],
  );
  // Status, level and plan reads can finish in any order. A successful
  // read only clears its own error.
  const [statusError, setStatusError] = useState("");
  const [levelFailed, setLevelFailed] = useState<{
    key: string;
    error: string;
  } | null>(null);
  if (levelFailed && levelFailed.key !== levelKey) setLevelFailed(null);
  const levelError = levelFailed?.error ?? "";
  // A cancelled search stays paused across index updates, but never across
  // navigation. Changing depth also selects a different level.
  const [cancelledKey, setCancelledKey] = useState<string | null>(null);
  if (cancelledKey && cancelledKey !== levelKey) setCancelledKey(null);
  const searchCancelled = cancelledKey === levelKey;

  useEffect(() => {
    const abort = new AbortController();
    void readUntilAnswered("code-graph/status", abort.signal)
      .then((s) => {
        if (abort.signal.aborted) return;
        setStatusError("");
        if (!(s as Status).indexExists) setLoaded(null);
        setStatus({ ...(s as Status), codeChanges });
      })
      .catch((e) => {
        if (!abort.signal.aborted)
          setStatusError(
            e instanceof Error && e.message ? e.message : String(e),
          );
      });
    return () => abort.abort();
  }, [codeChanges, statusTick]);
  useEffect(() => {
    if (!isWanted || !status?.indexExists || reuseFile || searchCancelled)
      return;
    const abort = new AbortController();
    let rechecking = false;
    const fail = (e: unknown) => {
      if (abort.signal.aborted) return;
      setLevelFailed({ key: levelKey, error: String(e) });
      // The index may have disappeared since the status read. Confirm once
      // per level load, even if both the folder and its links conflict.
      if (!rechecking && e instanceof ApiError && e.status === 409) {
        rechecking = true;
        setStatusTick((tick) => tick + 1);
      }
    };
    // Keep the current level mounted while it refreshes, including any
    // planning form the user is editing.
    const show = (data: LevelData) => {
      if (abort.signal.aborted) return;
      setLevelFailed(null);
      setLoaded({ key: levelKey, data, codeChanges });
    };
    // A planned item's parts come from the plan the view already has.
    if (level.type === "plan") return;
    if (level.type === "focus" || level.type === "path")
      readUntilAnswered(
        level.type === "focus"
          ? `code-graph/focus?id=${encodeURIComponent(level.id)}&direction=${level.direction}&depth=${level.depth}`
          : `code-graph/path?from=${encodeURIComponent(level.from)}&to=${encodeURIComponent(level.to)}&depth=${level.depth}`,
        abort.signal,
      )
        .then((d) => show(d as FocusView))
        .catch(fail);
    else if (level.type === "file")
      readUntilAnswered(
        "code-graph/file?path=" +
          encodeURIComponent(level.path) +
          (level.anchor
            ? "&anchor=" + encodeURIComponent(level.anchor)
            : level.page
              ? `&page=${level.page}`
              : ""),
        abort.signal,
      )
        .then((d) => show(d as FileView))
        .catch(fail);
    else {
      // Nodes first; the links between them follow when counted.
      const query =
        "?enter=1&dir=" +
        encodeURIComponent(level.dir) +
        (level.anchor
          ? "&anchor=" + encodeURIComponent(level.anchor)
          : level.page
            ? `&page=${level.page}`
            : "");
      const loadFolder = async () => {
        // A new index can land between these requests. Retry the pair once
        // without waiting for the workspace notification or mixing versions.
        for (let attempt = 0; attempt < 2; attempt++) {
          const nodes = readUntilAnswered(
            "code-graph/folder" + query,
            abort.signal,
          );
          const links = readUntilAnswered(
            "code-graph/folder-links" + query,
            abort.signal,
          ).catch((error: unknown) => {
            fail(error);
            return null;
          });
          const page = (await nodes) as FolderRead<FolderNodes>;
          if (abort.signal.aborted) return;
          const partial: FolderView = {
            ...page,
            edges: [],
            open: [],
            linksReady: false,
          };
          // Retain the whole previous drawing while its links refresh.
          // A new folder or changed children can show nodes immediately.
          if (page.snapshot)
            setLoaded((last) =>
              last?.key === levelKey &&
              "linksReady" in last.data &&
              last.data.linksReady &&
              sameChildren(last.data, partial)
                ? { ...last, refreshingLinks: true }
                : { key: levelKey, data: partial },
            );
          const counted = (await links) as FolderRead<FolderLinks> | null;
          if (abort.signal.aborted) return;
          if (!counted) {
            if (page.snapshot) setLoaded({ key: levelKey, data: partial });
            return;
          }
          if (page.snapshot && page.snapshot === counted.snapshot) {
            show({ ...partial, ...counted, linksReady: true });
            return;
          }
        }
        throw Error(
          "The code index changed while loading this folder. Retry when indexing finishes.",
        );
      };
      void loadFolder().catch(fail);
    }
    return () => abort.abort();
  }, [
    level,
    levelKey,
    status?.indexExists,
    codeChanges,
    levelTick,
    reuseFile,
    searchCancelled,
    isWanted,
  ]);

  function retryStatus() {
    setStatusError("");
    setStatusTick((tick) => tick + 1);
  }
  function retryLevel() {
    setCancelledKey(null);
    setLevelFailed(null);
    setLevelTick((tick) => tick + 1);
  }
  return {
    status,
    // After a failed first read, keep the job controls mounted during retries.
    initialStatusPending: !status && !statusError && statusTick === 0,
    firstProblem:
      status?.codeChanges === codeChanges && !statusError
        ? status.firstProblem
        : undefined,
    statusError,
    retryStatus,
    data,
    // A file plan covers every page. Keep its request live between pages,
    // but only draw the graph with the requested page's own data.
    dataForPlan: file ?? data,
    levelError,
    retryLevel,
    searchCancelled,
    cancelSearch: () => setCancelledKey(levelKey),
    refreshingLinks: loaded?.key === levelKey && loaded.refreshingLinks,
  };
}
