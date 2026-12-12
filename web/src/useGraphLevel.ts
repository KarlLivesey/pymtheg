// SPDX-License-Identifier: MIT
import { useEffect, useMemo, useState } from "react";
import type { FileView } from "../../src/studio/code-graph";
import type {
  FolderLinks,
  FolderNodes,
} from "../../src/studio/code-graph-folders";
import type { FocusView } from "../../src/studio/code-graph-focus";
import type { Level, LevelData } from "./code-graph-draw";
import { api } from "./api";

interface Status {
  indexExists: boolean;
  counts?: { files: number; symbols: number; links: number };
}

/** Load the current level once an index exists. Retrying a failed read
 * keeps the user's location, selection and open planning forms. */
export function useGraphLevel(level: Level, codeChanges: number) {
  const [status, setStatus] = useState<Status | null>(null);
  const [statusTick, setStatusTick] = useState(0);
  const [levelTick, setLevelTick] = useState(0);
  const levelKey = JSON.stringify(level);
  // Each answer and selection belongs to the level it was made on.
  const [loaded, setLoaded] = useState<{
    key: string;
    data: LevelData;
  } | null>(null);
  const planItem = level.type === "plan" ? level.item : null;
  const data = useMemo<LevelData | null>(
    () =>
      planItem !== null
        ? { planItem }
        : loaded?.key === levelKey
          ? loaded.data
          : null,
    [planItem, loaded, levelKey],
  );
  // Status, level and plan reads can finish in any order. A successful
  // read only clears its own error.
  const [statusError, setStatusError] = useState("");
  const [levelFailed, setLevelFailed] = useState<{
    key: string;
    error: string;
  } | null>(null);
  const levelError = levelFailed?.key === levelKey ? levelFailed.error : "";

  useEffect(() => {
    const abort = new AbortController();
    void api("code-graph/status", undefined, abort.signal)
      .then((s) => {
        if (abort.signal.aborted) return;
        setStatusError("");
        setStatus(s as Status);
      })
      .catch((e) => {
        if (!abort.signal.aborted) setStatusError(String(e));
      });
    return () => abort.abort();
  }, [codeChanges, statusTick]);
  useEffect(() => {
    if (!status?.indexExists) return;
    const abort = new AbortController();
    const fail = (e: unknown) => {
      if (!abort.signal.aborted)
        setLevelFailed({ key: levelKey, error: String(e) });
    };
    // Keep the current level mounted while it refreshes, including any
    // planning form the user is editing.
    const show = (data: LevelData) => {
      if (abort.signal.aborted) return;
      // Nodes can arrive after the folder's links have already failed.
      if (!("linksReady" in data) || data.linksReady) setLevelFailed(null);
      setLoaded({ key: levelKey, data });
    };
    // A planned item's parts come from the plan the view already has.
    if (level.type === "plan") return;
    if (level.type === "focus" || level.type === "path")
      api(
        level.type === "focus"
          ? `code-graph/focus?id=${encodeURIComponent(level.id)}&direction=${level.direction}&depth=${level.depth}`
          : `code-graph/path?from=${encodeURIComponent(level.from)}&to=${encodeURIComponent(level.to)}`,
        undefined,
        abort.signal,
      )
        .then((d) => show(d as FocusView))
        .catch(fail);
    else if (level.type === "file")
      api(
        "code-graph/file?path=" + encodeURIComponent(level.path),
        undefined,
        abort.signal,
      )
        .then((d) => show(d as FileView))
        .catch(fail);
    else {
      // Nodes first; the links between them follow when counted.
      const dir = encodeURIComponent(level.dir);
      const nodes = api(
        "code-graph/folder?dir=" + dir,
        undefined,
        abort.signal,
      );
      const links = api(
        "code-graph/folder-links?dir=" + dir,
        undefined,
        abort.signal,
      );
      nodes
        .then((n) =>
          show({
            ...(n as FolderNodes),
            edges: [],
            open: [],
            linksReady: false,
          }),
        )
        .catch(fail);
      Promise.all([nodes, links])
        .then(([n, l]) =>
          show({
            ...(n as FolderNodes),
            ...(l as FolderLinks),
            linksReady: true,
          }),
        )
        .catch(fail);
    }
    return () => abort.abort();
  }, [level, levelKey, status?.indexExists, codeChanges, levelTick]);

  function retryStatus() {
    setStatusError("");
    setStatusTick((tick) => tick + 1);
  }
  function retryLevel() {
    setLevelFailed(null);
    setLevelTick((tick) => tick + 1);
  }
  return { status, statusError, retryStatus, data, levelError, retryLevel };
}
