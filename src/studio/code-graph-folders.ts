// SPDX-License-Identifier: MIT
// The folder levels of Studio's code graph: a folder's children as nodes (the
// largest, up to a page) and the counted links between them. Children on
// other pages share one node, as do the files outside the folder.
import { FOLDER_PAGE_SIZE } from "../shared/graph-pages.js";
import {
  folderChildren,
  folderLinkCounts,
  OUTSIDE,
  type FolderChild,
  type FolderRollup,
} from "../graph/store-folders.js";
import type { EdgeClass, OpenClass } from "../graph/store-view.js";
import { MORE, type CodeGraphEdge, type OpenCount } from "./code-graph.js";

export interface FolderNode {
  /** The node id at this level: a child folder's or file's first path segment. */
  id: string;
  /** What the node shows: a folder chain with one entry is shown as one node. */
  label: string;
  /** The folder to open, or the file. */
  path: string;
  type: "dir" | "file";
  files: number;
  symbols: number;
}
export interface FolderNodes {
  dir: string;
  nodes: FolderNode[];
  /** The page found when navigating up from a child. */
  page?: number;
  /** Children on other pages, merged into the node `@more`. */
  more: number;
}
export interface FolderLinks {
  dir: string;
  edges: CodeGraphEdge[];
  open: OpenCount[];
}

export function folderNode(
  dir: string,
  { id, files, symbols, first, last }: FolderChild,
): FolderNode {
  const prefix = dir && dir + "/";
  const file = files === 1 && first === prefix + id;
  // The paths' common folder: a one-child folder chain is one node.
  const path = file ? first : commonFolder(first, last);
  return {
    id,
    label: path.slice(prefix.length),
    path,
    type: file ? "file" : "dir",
    files,
    symbols,
  };
}

export function folderNodes(
  rollup: FolderRollup,
  dir: string,
  offset = 0,
  anchor = "",
): FolderNodes {
  const { children, total, page } = folderChildren(
    rollup,
    dir,
    FOLDER_PAGE_SIZE,
    anchor ? { holding: anchor } : { offset },
  );
  const nodes = children
    .map((child) => folderNode(dir, child))
    .sort((a, b) => a.label.localeCompare(b.label));
  return {
    dir,
    nodes,
    more: total - children.length,
    ...(anchor ? { page } : {}),
  };
}

/** The folder itself, or the first below it with more than one entry: a level
 * with a single folder in it is nothing to choose from. */
export function firstWithChoice(rollup: FolderRollup, dir: string): string {
  for (;;) {
    const { nodes, more } = folderNodes(rollup, dir);
    const [only] = nodes;
    if (!only || nodes.length > 1 || more || only.type !== "dir") return dir;
    dir = only.path;
  }
}

/** Count links against exactly the children already ranked for this page. */
export function folderLinks(
  rollup: FolderRollup,
  { dir, nodes }: FolderNodes,
  check?: () => void,
): FolderLinks {
  const shown = new Set(nodes.map((node) => node.id));
  const node = (id: string) => (id === OUTSIDE || shown.has(id) ? id : MORE);
  const edges = new Map<string, CodeGraphEdge>();
  const open = new Map<string, OpenCount>();
  // A single displayed edge can cover many child pairs. Add each to the
  // visible counts without retaining a row per pair.
  for (const [src, dst, kind, reach, count] of folderLinkCounts(
    rollup,
    dir,
    check,
  )) {
    const a = node(src);
    if (dst === null) {
      const key = JSON.stringify([a, kind, reach]);
      const seen = open.get(key);
      if (seen) seen.count += count;
      else
        open.set(key, { node: a, kind, resolution: reach as OpenClass, count });
      continue;
    }
    const b = node(dst);
    const key = JSON.stringify([a, b, kind, reach]);
    const seen = edges.get(key);
    if (seen) seen.count += count;
    else
      edges.set(key, {
        from: a,
        to: b,
        kind,
        class: reach as EdgeClass,
        count,
      });
  }
  return { dir, edges: [...edges.values()], open: [...open.values()] };
}

/** The deepest folder holding two paths (the first and last of a sorted set hold all). */
function commonFolder(first: string, last: string): string {
  const a = first.split("/").slice(0, -1),
    b = last.split("/").slice(0, -1);
  let i = 0;
  while (i < a.length && i < b.length && a[i] === b[i]) i++;
  return a.slice(0, i).join("/");
}
