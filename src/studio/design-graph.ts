// SPDX-License-Identifier: MIT
// Studio's design graph: the plan as groups (each top-level record with all
// its parts, and the loose records of each plan folder), the counted
// connections between groups by kind, and one group's records a page at a
// time with their connections. Everything is read from the store's plan rows
// by SQL aggregates (`plan_records`, `plan_record_links`, `code_links`), so a
// level holds its own nodes and counts, never the whole plan.
import type { DatabaseSync } from "node:sqlite";
import { planRowsFresh } from "../architecture/plan-rows.js";
import type { ArchitectureAccess } from "./service-architecture-access.js";
import * as architectureAccess from "./service-architecture-access.js";

/** Groups shown at the top level; the rest are counted in `@more`. */
export const GROUP_LIMIT = 60;
/** Records shown of one group at a time. */
export const PAGE = 60;
export const MORE = "@more";

export interface DesignNode {
  id: string;
  label: string;
  detail: string;
  type: "group" | "record" | "more";
  /** Records in the group (1 for a record). */
  records: number;
  /** Active code links of its records. */
  codeLinks: number;
}
export interface DesignEdge {
  from: string;
  to: string;
  /** Count by connection kind (`depends-on`, `satisfies`, `part of`, …). */
  kinds: Record<string, number>;
}
export interface DesignLevel {
  /** The group shown, or null for the top level. */
  group: string | null;
  nodes: DesignNode[];
  edges: DesignEdge[];
  /** Groups (top level) or records (a group) in all. */
  total: number;
  offset: number;
  /** Where the next page starts, or null when this is the last. */
  nextOffset: number | null;
}

/**
 * Each record's group (`g`: `id`, `grp`), as `plan:<id>` and either its
 * top-level record's ID, when that record has parts, or `folder:<the plan
 * folder>`. A record whose parent is not a record starts its own tree.
 */
const groups = `WITH RECURSIVE
up(id, bare, root, document) AS (
  SELECT 'plan:' || p.id, p.id, 'plan:' || p.id, p.document FROM plan_records p
  WHERE p.parent IS NULL
    OR NOT EXISTS (SELECT 1 FROM plan_records q WHERE q.id = substr(p.parent, 6))
  UNION
  SELECT 'plan:' || p.id, p.id, up.root, p.document
  FROM up JOIN plan_records p ON p.parent = up.id
),
g AS (
  SELECT id, bare,
    CASE WHEN COUNT(*) OVER (PARTITION BY root) > 1 THEN root
      ELSE 'folder:' || rtrim(document, replace(document, '/', '')) END AS grp
  FROM up
)`;

/**
 * Runs `use` with each record's group (`groups`) in the temp table
 * `design_groups (id, grp)`, keyed by record and indexed by group, made
 * once for the level: joined as a CTE instead, each link would scan every
 * record. Dropped after; nothing awaits in between, so no other read of
 * the connection sees it.
 */
function withGroups<T>(db: DatabaseSync, use: () => T): T {
  db.exec(
    `DROP TABLE IF EXISTS temp.design_groups;
     CREATE TEMP TABLE design_groups (id TEXT PRIMARY KEY, grp TEXT NOT NULL) WITHOUT ROWID;
     ${groups} INSERT OR IGNORE INTO temp.design_groups SELECT id, grp FROM g;
     CREATE INDEX temp.design_groups_grp ON design_groups (grp);`,
  );
  try {
    return use();
  } finally {
    db.exec("DROP TABLE IF EXISTS temp.design_groups");
  }
}

/** Active code links by record (`plan:<id>`). */
const codeLinkCounts = `links AS (
  SELECT CASE WHEN json_extract(key, '$[0]') LIKE 'plan:%'
      THEN json_extract(key, '$[0]')
      ELSE 'plan:' || json_extract(key, '$[0]') END AS record,
    COUNT(*) AS n
  FROM code_links WHERE removed = 0 GROUP BY 1
)`;

const hasTable = (db: DatabaseSync, name: string) =>
  !!db.prepare("SELECT 1 FROM sqlite_master WHERE name = ?").get(name);

function codeLinksBy(
  db: DatabaseSync,
  query: string,
  ...args: (string | number)[]
): Map<string, number> {
  if (!hasTable(db, "code_links")) return new Map();
  return new Map(
    db
      .prepare(query)
      .all(...args)
      .map((r) => [String(r.key), Number(r.n)]),
  );
}

/** A group's name and what it holds. */
function groupNode(
  db: DatabaseSync,
  grp: string,
  records: number,
  codeLinks: number,
): DesignNode {
  if (grp.startsWith("folder:")) {
    const folder = grp.slice(7).replace(/\/$/, "") || "(top)";
    return {
      id: grp,
      label: `Loose records in ${folder}`,
      detail: `${records} records without parts`,
      type: "group",
      records,
      codeLinks,
    };
  }
  const root = db
    .prepare("SELECT kind, title FROM plan_records WHERE id = ? LIMIT 1")
    .get(grp.slice(5));
  return {
    id: grp,
    label: root ? String(root.title) : grp.slice(5),
    detail: `${root ? String(root.kind) : "record"} ${grp.slice(5)} · ${records} records`,
    type: "group",
    records,
    codeLinks,
  };
}

/** Adds `n` connections of `kind` from `from` to `to`. */
function addEdge(
  edges: Map<string, DesignEdge>,
  from: string,
  to: string,
  kind: string,
  n: number,
) {
  if (from === to) return;
  const key = `${from}\u0000${to}`;
  const edge = edges.get(key) ?? { from, to, kinds: {} };
  edge.kinds[kind] = (edge.kinds[kind] ?? 0) + n;
  edges.set(key, edge);
}

/**
 * The top level: the largest groups by record count (`GROUP_LIMIT` from
 * `offset`, the others counted in `@more`), and the connections between
 * them by kind.
 */
export function designGraphTop(db: DatabaseSync, offset = 0): DesignLevel {
  return withGroups(db, () => topLevel(db, offset));
}
function topLevel(db: DatabaseSync, offset: number): DesignLevel {
  const sized = db
    .prepare(
      "SELECT grp, COUNT(*) AS n FROM temp.design_groups GROUP BY grp ORDER BY n DESC, grp",
    )
    .all()
    .map((r) => [String(r.grp), Number(r.n)] as const);
  const shown = sized.slice(offset, offset + GROUP_LIMIT);
  const shownIds = new Set(shown.map(([grp]) => grp));
  const rest = sized.length - offset - shown.length;
  const code = codeLinksBy(
    db,
    `WITH ${codeLinkCounts} SELECT g.grp AS key, SUM(links.n) AS n FROM links JOIN temp.design_groups g ON g.id = links.record GROUP BY g.grp`,
  );
  const nodes = shown.map(([grp, n]) =>
    groupNode(db, grp, n, code.get(grp) ?? 0),
  );
  if (rest > 0)
    nodes.push({
      id: MORE,
      label: `${rest} more groups`,
      detail: "Open to show the next groups",
      type: "more",
      records: sized.slice(offset + GROUP_LIMIT).reduce((t, [, n]) => t + n, 0),
      codeLinks: 0,
    });
  const edges = new Map<string, DesignEdge>();
  const placed = (grp: string) =>
    shownIds.has(grp) ? grp : rest > 0 ? MORE : null;
  for (const r of db
    .prepare(
      `SELECT a.grp AS source, b.grp AS target, l.kind, COUNT(*) AS n
       FROM plan_record_links l JOIN temp.design_groups a ON a.id = l.source
         JOIN temp.design_groups b ON b.id = l.target
       WHERE a.grp <> b.grp GROUP BY 1, 2, 3`,
    )
    .all()) {
    const from = placed(String(r.source)),
      to = placed(String(r.target));
    if (from && to) addEdge(edges, from, to, String(r.kind), Number(r.n));
  }
  return {
    group: null,
    nodes,
    edges: [...edges.values()],
    total: sized.length,
    offset,
    nextOffset: rest > 0 ? offset + GROUP_LIMIT : null,
  };
}

/**
 * One group's records, a page at a time (`PAGE` from `offset`, in plan
 * order), with their parts and connections: a connection to or from a
 * record outside the page is drawn to that record's group.
 */
export function designGraphGroup(
  db: DatabaseSync,
  group: string,
  offset = 0,
): DesignLevel {
  // The group's records, as their plan rows' bare IDs.
  const members = group.startsWith("folder:")
    ? `members(bare) AS (
        SELECT p.id FROM plan_records p
        WHERE rtrim(p.document, replace(p.document, '/', '')) = ?1
          AND (p.parent IS NULL OR NOT EXISTS (SELECT 1 FROM plan_records q WHERE q.id = substr(p.parent, 6)))
          AND NOT EXISTS (SELECT 1 FROM plan_records c WHERE c.parent = 'plan:' || p.id))`
    : `members(bare) AS (
        SELECT ?1 UNION
        SELECT p.id FROM members JOIN plan_records p ON p.parent = 'plan:' || members.bare)`;
  const key = group.startsWith("folder:") ? group.slice(7) : group.slice(5);
  const total = Number(
    db
      .prepare(
        `WITH RECURSIVE ${members} SELECT COUNT(*) AS n FROM members JOIN plan_records p ON p.id = members.bare`,
      )
      .get(key)?.n ?? 0,
  );
  const page = db
    .prepare(
      `WITH RECURSIVE ${members}
       SELECT p.document, p.position, p.id, p.kind, p.title, p.parent
       FROM members JOIN plan_records p ON p.id = members.bare
       ORDER BY p.document, p.position LIMIT ?2 OFFSET ?3`,
    )
    .all(key, PAGE, offset);
  const ids = new Set(page.map((r) => "plan:" + String(r.id)));
  const list = JSON.stringify([...ids]);
  const code = codeLinksBy(
    db,
    `WITH ${codeLinkCounts} SELECT record AS key, n FROM links WHERE record IN (SELECT value FROM json_each(?))`,
    list,
  );
  const nodes: DesignNode[] = page.map((r) => {
    const id = "plan:" + String(r.id);
    return {
      id,
      label: String(r.title),
      detail: `${String(r.kind)} ${String(r.id)}`,
      type: "record",
      records: 1,
      codeLinks: code.get(id) ?? 0,
    };
  });
  const edges = new Map<string, DesignEdge>();
  for (const r of page)
    if (typeof r.parent === "string" && ids.has(r.parent))
      addEdge(edges, "plan:" + String(r.id), r.parent, "part of", 1);
  // Connections that touch the page, each end outside it shown as its group.
  const links = db
    .prepare(
      `SELECT source, target, kind FROM plan_record_links
       WHERE source IN (SELECT value FROM json_each(?1))
          OR target IN (SELECT value FROM json_each(?1))`,
    )
    .all(list)
    .map((r) => [String(r.source), String(r.target), String(r.kind)] as const);
  const outside = new Set(
    links.flatMap(([s, t]) => [s, t]).filter((id) => !ids.has(id)),
  );
  const groupOf = new Map<string, string>();
  const sizes = new Map<string, number>();
  if (outside.size)
    withGroups(db, () => {
      for (const r of db
        .prepare(
          "SELECT id, grp FROM temp.design_groups WHERE id IN (SELECT value FROM json_each(?))",
        )
        .all(JSON.stringify([...outside])))
        groupOf.set(String(r.id), String(r.grp));
      const size = db.prepare(
        "SELECT COUNT(*) AS n FROM temp.design_groups WHERE grp = ?",
      );
      for (const grp of new Set(groupOf.values()))
        sizes.set(grp, Number(size.get(grp)?.n ?? 0));
    });
  const shownGroups = new Map<string, number>();
  const end = (id: string) => {
    if (ids.has(id)) return id;
    const grp = groupOf.get(id);
    if (!grp) return null;
    // A connection within the group to a record on another page is drawn
    // to the next page's node.
    const at = grp === group ? MORE : grp;
    shownGroups.set(at, 0);
    return at;
  };
  for (const [source, target, kind] of links) {
    const from = end(source),
      to = end(target);
    if (from && to) addEdge(edges, from, to, kind, 1);
  }
  const nextOffset = offset + PAGE < total ? offset + PAGE : null;
  for (const grp of shownGroups.keys())
    if (grp !== MORE) nodes.push(groupNode(db, grp, sizes.get(grp) ?? 0, 0));
  if (nextOffset !== null || shownGroups.has(MORE))
    nodes.push({
      id: MORE,
      label:
        nextOffset !== null
          ? `${total - nextOffset} more records`
          : "Earlier records",
      detail: "Records of this group on other pages",
      type: "more",
      records: Math.max(0, total - page.length),
      codeLinks: 0,
    });
  return {
    group,
    nodes,
    edges: [...edges.values()],
    total,
    offset,
    nextOffset,
  };
}

/** A level as Studio asks for it: no plan yet, rows not current yet (they
 * are rebuilt by the next write), or the level. */
export type DesignGraphAnswer =
  | { planned: false }
  | { planned: true; current: false }
  | { planned: true; current: true; level: DesignLevel };

/** The top level (no `group`) or one group's page, from the active
 * revision's plan rows. */
export async function designGraphLevel(
  architecture: ArchitectureAccess,
  group: string,
  offset: number,
): Promise<DesignGraphAnswer> {
  const store = await architectureAccess.open(architecture);
  if (!store || !hasTable(store.db, "plan_records")) return { planned: false };
  if (!planRowsFresh(store.db)) return { planned: true, current: false };
  return {
    planned: true,
    current: true,
    level: group
      ? designGraphGroup(store.db, group, offset)
      : designGraphTop(store.db, offset),
  };
}
