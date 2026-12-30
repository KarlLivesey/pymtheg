// SPDX-License-Identifier: MIT
// The plan over one level of Studio's code graph, worked out on the server
// so the browser holds only what the level shows: per node, how many planned
// items it holds and how many are built (with a short list), the planned
// items drawn at this level, the parts folded into each node, and the
// version's progress as totals. Look up code and planned locations by path. At the
// project root, scan unplaced items once in plan order.
import {
  planItemsWithCodeAtPaths,
  plannedAtPath,
  plannedAtPaths,
  plannedPartsInVersion,
  planVersionStatus,
  visitItemsWithCodeAtPaths,
  visitUnplaced,
  visitVersionConnections,
  type PlannedRow,
  type PlanVersionItem,
  type PlanVersionStatus,
} from "../architecture/plan-versions-store.js";
import { PlanVersionError } from "../architecture/plan-versions.js";
import { loadDesignTextForRead } from "../architecture/design-read.js";
import { codeKinds } from "../architecture/plan-status.js";

/** The level being shown, with the ids of its nodes (as the graph names them). */
export type PlanLevelRequest =
  | {
      type: "folder";
      dir: string;
      nodes: string[];
      /** The folder that was asked for, where `dir` is the first below it with
       * a choice: what is planned in between, with no code yet, is shown. */
      from?: string;
    }
  | { type: "file"; path: string }
  | { type: "plan"; item: string }
  /** A focus or path: its declarations, as `file\u0000identity`. */
  | { type: "declarations"; nodes: string[] };

export interface NodePlan {
  items: number;
  built: number;
  /** The first items it holds, for the panel. */
  list: PlanVersionItem[];
}
export interface PlanLevel {
  version: Omit<NonNullable<PlanVersionStatus["version"]>, "items"> | null;
  versions: PlanVersionStatus["versions"];
  versionsTotal: number;
  revision: string;
  /** Planned items each node holds, by node key: a child's first path
   * segment, `@file` or a declaration's identity, or `file\u0000identity`. */
  nodes: Record<string, NodePlan>;
  /** Items drawn at this level as their own nodes. */
  planned: PlanVersionItem[];
  plannedTotal: number;
  /** Parts folded into a node here (a node key, or `plan:<id>`). */
  parts: Record<string, number>;
  /** Planned connections between the nodes that show their two items
   * (node keys, or `plan:<id>` for a planned node), counted by kind. */
  connections: { from: string; to: string; kinds: Record<string, number> }[];
  /** Titles of the first items still to build, for the summary. */
  toBuild: { item: string; title: string; drawn: boolean }[];
}

export const graphVersionsPerPage = 20;

/** Keep the full note on the selected version only. The store also supplies
 * notes and starting revisions on every row in the selector's page. */
export function graphVersionChoices(
  page: Pick<PlanVersionStatus, "versions" | "versionsTotal">,
) {
  return {
    versions: page.versions.map(({ id, title, status, items }) => ({
      id,
      title,
      status,
      items,
    })),
    versionsTotal: page.versionsTotal,
  };
}

const PAGE = 1000,
  NODE_LIST = 12,
  PLANNED_LIMIT = 100,
  TO_BUILD_LISTED = 12;
/** Kinds that are code: a planned item of one is drawn as a node. */
const CODE_KINDS: ReadonlySet<string> = new Set([...codeKinds, "component"]);

const empty = (): PlanLevel => ({
  version: null,
  versions: [],
  versionsTotal: 0,
  revision: "",
  nodes: {},
  planned: [],
  plannedTotal: 0,
  parts: {},
  connections: [],
  toBuild: [],
});

export async function planLevel(
  root: string,
  version: string | undefined,
  level: PlanLevelRequest,
): Promise<PlanLevel> {
  // Share Studio's check of the design folder across the whole answer.
  // A read can use the watch and need not write file metadata to the store.
  await loadDesignTextForRead(root);
  // The version's totals, with the first items still to build.
  let first: PlanVersionStatus;
  try {
    const status = (chosen?: string) =>
      planVersionStatus({
        root,
        storedGraph: true,
        designLoaded: true,
        toBuildOnly: true,
        limit: TO_BUILD_LISTED,
        versionsLimit: graphVersionsPerPage,
        ...(chosen ? { version: chosen } : {}),
      });
    first = await status(version);
    // Unasked, an open version with nothing in it yet shows the latest one
    // that has items, so finishing a version does not blank the graph.
    const latest = first.versions.find((v) => v.items > 0);
    if (!version && first.version && !first.version.progress.total && latest)
      first = await status(latest.id);
  } catch (error) {
    if (error instanceof PlanVersionError && error.code === "no-plan")
      return empty();
    throw error;
  }
  const history = graphVersionChoices(first);
  if (!first.version) return { ...empty(), ...history };
  const asked = {
    root,
    storedGraph: true,
    designLoaded: true,
    version: first.version.id,
  } as const;
  const result = empty();
  /** Where each item shown here is: its node key, or `plan:<id>`. */
  const holder = new Map<string, string>();
  type PathsOf = (item: string) => string[];
  let folderOf:
    | ((item: string, pathsOf: PathsOf) => string | undefined)
    | undefined;
  const tag = (node: string, item: PlanVersionItem) => {
    const entry = (result.nodes[node] ??= { items: 0, built: 0, list: [] });
    if (entry.list.length < NODE_LIST) entry.list.push(item);
    holder.set(item.item, node);
  };
  const drawHere = (item: PlanVersionItem) => {
    if (holder.has(item.item)) return;
    holder.set(item.item, "plan:" + item.item);
    result.plannedTotal++;
    if (result.planned.length < PLANNED_LIMIT) result.planned.push(item);
  };
  // Drawn as planned: a code item in the version with no code of its own,
  // still planned, or built through its parts (a component or module stays
  // drawn so its parts can be opened from it).
  const plannedCode = (item: PlannedRow) =>
    item.inVersion &&
    (item.state === "planned" || item.state === "built") &&
    !item.links.length &&
    CODE_KINDS.has(item.kind);
  /** Draw exact placements a page at a time. Only the rows and total
   * are needed here, not a progress count over the path on every page. */
  const drawPlaced = async (path: string) => {
    for (let offset = 0; ; offset += PAGE) {
      const page = await plannedAtPath({
        ...asked,
        path,
        exact: true,
        offset,
        limit: PAGE,
        counts: false,
      });
      for (const item of page.items) if (plannedCode(item)) drawHere(item);
      if (offset + PAGE >= page.total) return;
    }
  };
  /** Draws what is planned below a folder where `isUnshown` says that no node
   * here holds it: its code is not there yet. */
  const drawUnshown = async (
    dir: string,
    isUnshown: (path: string) => boolean,
  ) => {
    const unshown = new Map<string, PlannedRow>();
    // What each record below is part of, to fold parts across records
    // that are not drawn themselves.
    const parentOf = new Map<string, string>();
    for (let offset = 0; ; offset += PAGE) {
      const page = await plannedAtPath({
        ...asked,
        path: dir,
        offset,
        limit: PAGE,
        counts: false,
      });
      for (const item of page.items) {
        if (item.parent) parentOf.set(item.item, item.parent);
        if (
          item.path !== undefined &&
          isUnshown(item.path) &&
          plannedCode(item)
        )
          unshown.set(item.item, item);
      }
      if (offset + PAGE >= page.total) break;
    }
    // A part folds into the topmost of its ancestors drawn here (a cycle
    // stops after a few steps).
    const hostOf = (item: PlannedRow) => {
      let host: string | undefined;
      let ancestor = item.parent;
      for (let step = 0; ancestor && step < 64; step++) {
        if (unshown.has(ancestor)) host = ancestor;
        ancestor = parentOf.get(ancestor);
      }
      return host;
    };
    for (const item of unshown.values()) if (!hostOf(item)) drawHere(item);
    for (const item of unshown.values()) {
      const host = hostOf(item);
      if (host && !holder.has(item.item)) holder.set(item.item, "plan:" + host);
    }
  };
  const drawPlannedIn = async (dir: string) => {
    if (dir) return drawPlaced(dir);
    await visitUnplaced({ ...asked, kinds: CODE_KINDS }, (item) => {
      if (plannedCode(item)) drawHere(item);
    });
  };
  if (level.type === "folder") {
    // Every child on screen in one read of each kind: code under it, and
    // items planned under it (with counts over all of them).
    const prefix = level.dir ? level.dir + "/" : "";
    const paths = level.nodes.map((node) => prefix + node);
    // A short preview must not cut off the connections of later items.
    // Keep at most one extra page of IDs across the whole level.
    const extra = new Map<string, string>();
    let overflow = false;
    const code = await planItemsWithCodeAtPaths(
      { ...asked, paths, limit: NODE_LIST },
      (path, item) => {
        if (extra.size >= PAGE) overflow = true;
        else extra.set(item, path.slice(prefix.length));
      },
    );
    const placed = await plannedAtPaths({ ...asked, paths, limit: NODE_LIST });
    level.nodes.forEach((node, index) => {
      const withCode = code.byPath[paths[index]!],
        planned = placed.byPath[paths[index]!];
      const listed = (planned?.items ?? []).filter(plannedCode);
      const items =
        (withCode?.counts.total ?? 0) +
        (planned?.counts.planned ?? 0) +
        // Parts with no place of their own go where their parent goes.
        listed.reduce((sum, item) => sum + item.parts, 0);
      if (!items) return;
      result.nodes[node] = {
        items,
        built: withCode?.counts.built ?? 0,
        list: [],
      };
      for (const item of [...(withCode?.items ?? []), ...listed])
        tag(node, item);
    });
    // Preserve the node already chosen for any listed record. For an
    // unlisted one, the last matching child wins, just as in tag().
    if (overflow) {
      const order = new Map(level.nodes.map((node, i) => [node, i]));
      // Connections often share endpoints. Within this scan, remember one
      // page of answers, including items outside the visible folders.
      const folders = new Map<string, string | undefined>();
      folderOf = (item, pathsOf) => {
        if (folders.has(item)) return folders.get(item);
        let last = -1;
        for (const file of pathsOf(item)) {
          if (!file.startsWith(prefix)) continue;
          const node = file.slice(prefix.length).split("/")[0]!;
          if (result.nodes[node]) last = Math.max(last, order.get(node) ?? -1);
        }
        const node = level.nodes[last];
        if (folders.size >= PAGE) folders.clear();
        folders.set(item, node);
        return node;
      };
    } else {
      for (const [item, node] of extra)
        if (result.nodes[node] && !holder.has(item)) holder.set(item, node);
    }
    // Planned below this folder where no node here holds it (its code is
    // not there yet): drawn here. Counted first, so a level whose nodes hold
    // every placed item reads no more.
    const shownUnder = paths.reduce(
      (total, path) => total + (placed.byPath[path]?.total ?? 0),
      0,
    );
    const under = await plannedAtPath({
      ...asked,
      path: level.dir,
      limit: 1,
      counts: false,
    });
    if (under.total > shownUnder) {
      const shown = new Set(level.nodes);
      await drawUnshown(level.dir, (path) => {
        const below = path.slice(prefix.length);
        return !!below && !shown.has(below.split("/")[0]!);
      });
    }
    // Planned in this folder itself; at the project, the unplaced items.
    await drawPlannedIn(level.dir);
    const { from } = level;
    if (from !== undefined && from !== level.dir) {
      await drawUnshown(
        from,
        (path) => path !== level.dir && !path.startsWith(prefix),
      );
      if (!from) await drawPlannedIn(from);
    }
  } else if (level.type === "file" || level.type === "declarations") {
    const visible = level.type === "declarations" ? new Set(level.nodes) : null;
    const paths =
      level.type === "file"
        ? [level.path]
        : level.nodes.map((key) => key.split("\u0000")[0]!);
    await visitItemsWithCodeAtPaths({ ...asked, paths }, (item) => {
      // One record can be read through several files. Its first visible
      // link holds it for both the badge and the planned connections.
      if (holder.has(item.item)) return;
      let node: string | undefined;
      if (level.type === "file") {
        const link = item.links.find((l) => l.path === level.path);
        node = link?.identity ?? "@file";
      } else {
        for (const link of item.links) {
          const key = link.path + "\u0000" + link.identity;
          if (visible?.has(key)) {
            node = key;
            break;
          }
        }
      }
      if (node === undefined) return;
      const entry = (result.nodes[node] ??= { items: 0, built: 0, list: [] });
      // A disabled (optional) entry is listed, never counted.
      if (item.state !== "disabled") entry.items++;
      if (item.state === "built") entry.built++;
      tag(node, item);
    });
    if (level.type === "file") await drawPlaced(level.path);
  } else
    for (let offset = 0; ; offset += PAGE) {
      const page = await plannedPartsInVersion({
        ...asked,
        item: level.item,
        offset,
        limit: PAGE,
      });
      for (const item of page.items) if (item.inVersion) drawHere(item);
      if (offset + PAGE >= page.total) break;
    }
  // Parts of each planned item drawn here, as its row counts them.
  for (const item of result.planned)
    if ("parts" in item && typeof item.parts === "number" && item.parts)
      result.parts["plan:" + item.item] = item.parts;
  // Planned connections between the nodes showing their two items.
  const joined = new Map<string, PlanLevel["connections"][number]>();
  const join = (
    source: string,
    target: string,
    kind: string,
    pathsOf: PathsOf,
  ) => {
    if (kind === "part-of") return;
    const from = holder.get(source) ?? folderOf?.(source, pathsOf);
    if (!from) return;
    const to = holder.get(target) ?? folderOf?.(target, pathsOf);
    if (!to || from === to) return;
    const key = from + "\u0000" + to;
    const edge = joined.get(key) ?? { from, to, kinds: {} };
    edge.kinds[kind] = (edge.kinds[kind] ?? 0) + 1;
    joined.set(key, edge);
  };
  if (folderOf || holder.size > 1)
    await visitVersionConnections(asked, join, folderOf ? undefined : holder);
  result.connections = [...joined.values()];
  const drawn = new Set(result.planned.map((i) => i.item));
  const totals: Partial<typeof first.version> = { ...first.version };
  delete totals.items;
  return {
    ...result,
    version: totals as PlanLevel["version"],
    ...history,
    revision: first.revision,
    toBuild: first.version.items.map((item) => ({
      item: item.item,
      title: item.title || item.item,
      drawn: drawn.has(item.item),
    })),
  };
}
