// SPDX-License-Identifier: MIT
// Studio's design graph: the plan as groups (each top-level record with all
// its parts, and the loose records of each plan folder), the counted
// connections between groups by kind, and one group's records a page at a
// time with their connections. Everything is read from the store's plan rows
// by SQL aggregates (`plan_records`, `plan_record_links`, `code_links`), so a
// level holds its own nodes and counts, never the whole plan. Nothing is
// dropped for being off the page: what is not shown is drawn as a node that
// stands for it (other pages, other groups), with its counts and edges.
import type { DatabaseSync } from "node:sqlite";
import { planRowsFresh } from "../architecture/plan-rows.js";
import { hash } from "../shared/identity.js";
import type { ArchitectureAccess } from "./service-architecture-access.js";
import * as architectureAccess from "./service-architecture-access.js";

/** Groups shown at the top level; the others are one `OTHERS` node. */
export const GROUP_LIMIT = 60;
/** Records shown of one group at a time. */
export const PAGE = 60;
/** Other groups a page draws on their own; the rest are one `OTHERS` node. */
export const LINKED_GROUPS = 30;
/** The group's records on other pages. */
export const MORE = "@more";
/** Groups not drawn on their own. */
export const OTHERS = "@others";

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
 * Each plan row's group (`g`: `document`, `position`, `id`, `grp`): its
 * top-level record's `plan:<id>` when that record has parts, otherwise
 * `folder:<the plan folder>`. A record whose parent is not a record starts
 * its own tree. Rows and trees are kept by place (`at`, `place`: the root's
 * document and position), so two definitions of one ID both count.
 */
const groups = `WITH RECURSIVE
up(document, position, id, root, at, place) AS (
  SELECT p.document, p.position, p.id, 'plan:' || p.id, p.document, p.position
  FROM plan_records p
  WHERE p.parent IS NULL
    OR NOT EXISTS (SELECT 1 FROM plan_records q WHERE q.id = substr(p.parent, 6))
  UNION
  SELECT p.document, p.position, p.id, up.root, up.at, up.place
  FROM up JOIN plan_records p ON p.parent = 'plan:' || up.id
),
g AS (
  SELECT document, position, id,
    CASE WHEN COUNT(*) OVER (PARTITION BY at, place) > 1 THEN root
      ELSE 'folder:' || rtrim(document, replace(document, '/', '')) END AS grp
  FROM up
)`;

/**
 * Runs `use` with each row's group (`groups`) in the temp table
 * `design_groups`, keyed by place and indexed by ID and by group, made once
 * for the level: joined as a CTE instead, each link would scan every record.
 * Made and dropped inside one `try`, with nothing awaited in between, so no
 * other read of the connection sees it and a failure leaves none behind.
 */
function withGroups<T>(db: DatabaseSync, use: () => T): T {
  try {
    db.exec(
      `DROP TABLE IF EXISTS temp.design_groups;
       CREATE TEMP TABLE design_groups (document TEXT, position INTEGER, id TEXT NOT NULL, grp TEXT NOT NULL, PRIMARY KEY (document, position)) WITHOUT ROWID;
       ${groups} INSERT OR IGNORE INTO temp.design_groups SELECT document, position, id, grp FROM g;
       CREATE INDEX temp.design_groups_id ON design_groups (id);
       CREATE INDEX temp.design_groups_grp ON design_groups (grp);`,
    );
    return use();
  } finally {
    db.exec(
      "DROP TABLE IF EXISTS temp.design_groups; DROP TABLE IF EXISTS temp.design_page",
    );
  }
}

/** A link's target row, when it names a record defined once: a reference to
 * an ID defined more than once is unresolved, as the index leaves it. */
const onceDefined =
  "(SELECT COUNT(*) FROM temp.design_groups d WHERE d.id = t.id) = 1";

/** Active code links by bare record ID. */
const codeLinkCounts = `links AS (
  SELECT CASE WHEN json_extract(key, '$[0]') LIKE 'plan:%'
      THEN substr(json_extract(key, '$[0]'), 6)
      ELSE json_extract(key, '$[0]') END AS record,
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
 * `offset`), every other group summed in one `OTHERS` node (records, code
 * links, and the connections among them), and the connections between them
 * by kind.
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
  const code = codeLinksBy(
    db,
    `WITH ${codeLinkCounts} SELECT g.grp AS key, SUM(links.n) AS n FROM links JOIN temp.design_groups g ON g.id = links.record GROUP BY g.grp`,
  );
  const nodes = shown.map(([grp, n]) =>
    groupNode(db, grp, n, code.get(grp) ?? 0),
  );
  const folded = sized.filter(([grp]) => !shownIds.has(grp));
  const placed = (grp: string) => (shownIds.has(grp) ? grp : OTHERS);
  const edges = new Map<string, DesignEdge>();
  let among = 0;
  for (const r of db
    .prepare(
      `SELECT a.grp AS source, t.grp AS target, l.kind, COUNT(*) AS n
       FROM plan_record_links l
       JOIN temp.design_groups a ON a.document = l.document AND a.position = l.position
       JOIN temp.design_groups t ON l.target LIKE 'plan:%' AND t.id = substr(l.target, 6)
       WHERE a.grp <> t.grp AND ${onceDefined} GROUP BY 1, 2, 3`,
    )
    .all()) {
    const from = placed(String(r.source)),
      to = placed(String(r.target));
    if (from === OTHERS && to === OTHERS) among += Number(r.n);
    else addEdge(edges, from, to, String(r.kind), Number(r.n));
  }
  if (folded.length)
    nodes.push({
      id: OTHERS,
      label: `${folded.length} other groups`,
      detail:
        `${offset > 0 ? "Earlier and later" : "Later"} groups` +
        (among ? ` · ${among} connections among them` : ""),
      type: "more",
      records: folded.reduce((t, [, n]) => t + n, 0),
      codeLinks: folded.reduce((t, [grp]) => t + (code.get(grp) ?? 0), 0),
    });
  return {
    group: null,
    nodes,
    edges: [...edges.values()],
    total: sized.length,
    offset,
    nextOffset:
      offset + GROUP_LIMIT < sized.length ? offset + GROUP_LIMIT : null,
  };
}

/** A plan row's node ID: its entity ID, qualified by its place as the index
 * qualifies an ID defined more than once (`plan:R1@…`). */
const recordNode = (
  id: string,
  document: string,
  position: number,
  repeated: boolean,
) =>
  "plan:" +
  id +
  (repeated ? "@" + hash(JSON.stringify([document, ["items", position]])) : "");

/**
 * One group's records, a page at a time (`PAGE` from `offset`, in plan
 * order), with their parts and connections. A connection's other end off the
 * page is drawn to the node standing for it: this group's other pages
 * (`MORE`), its own group, or, past `LINKED_GROUPS` groups, `OTHERS`; so a
 * page's edges are bounded by its nodes, never by its links.
 */
export function designGraphGroup(
  db: DatabaseSync,
  group: string,
  offset = 0,
): DesignLevel {
  return withGroups(db, () => groupLevel(db, group, offset));
}
function groupLevel(
  db: DatabaseSync,
  group: string,
  offset: number,
): DesignLevel {
  const total = Number(
    db
      .prepare("SELECT COUNT(*) AS n FROM temp.design_groups WHERE grp = ?")
      .get(group)?.n ?? 0,
  );
  const page = db
    .prepare(
      `SELECT g.document, g.position, g.id, p.kind, p.title, p.parent,
         (SELECT COUNT(*) FROM temp.design_groups d WHERE d.id = g.id) > 1 AS repeated
       FROM temp.design_groups g JOIN plan_records p
         ON p.document = g.document AND p.position = g.position
       WHERE g.grp = ? ORDER BY g.document, g.position LIMIT ? OFFSET ?`,
    )
    .all(group, PAGE, offset);
  db.exec(
    "CREATE TEMP TABLE design_page (document TEXT, position INTEGER, id TEXT NOT NULL, node TEXT NOT NULL, PRIMARY KEY (document, position)) WITHOUT ROWID",
  );
  const insert = db.prepare("INSERT INTO temp.design_page VALUES (?, ?, ?, ?)");
  const code = codeLinksBy(
    db,
    `WITH ${codeLinkCounts} SELECT record AS key, n FROM links WHERE record IN (SELECT value FROM json_each(?))`,
    JSON.stringify(page.map((r) => String(r.id))),
  );
  const nodes: DesignNode[] = page.map((r) => {
    const id = recordNode(
      String(r.id),
      String(r.document),
      Number(r.position),
      Number(r.repeated) === 1,
    );
    insert.run(String(r.document), Number(r.position), String(r.id), id);
    return {
      id,
      label: String(r.title),
      detail: `${String(r.kind)} ${String(r.id)}`,
      type: "record",
      records: 1,
      codeLinks: code.get(String(r.id)) ?? 0,
    };
  });
  // Each link that touches the page, by its page node, the place of its
  // other end and its kind: out of the page (`out` 1) or into it.
  const touching = `touch(here, kind, there, out) AS (
      SELECT pg.node, l.kind,
        COALESCE(tp.node, CASE WHEN t.grp = ?1 THEN '${MORE}' ELSE t.grp END), 1
      FROM plan_record_links l
      JOIN temp.design_page pg ON pg.document = l.document AND pg.position = l.position
      JOIN temp.design_groups t ON l.target LIKE 'plan:%' AND t.id = substr(l.target, 6)
      LEFT JOIN temp.design_page tp ON tp.document = t.document AND tp.position = t.position
      WHERE ${onceDefined}
    UNION ALL
      SELECT tp.node, l.kind, CASE WHEN s.grp = ?1 THEN '${MORE}' ELSE s.grp END, 0
      FROM temp.design_page tp
      JOIN temp.design_groups t ON t.document = tp.document AND t.position = tp.position
      JOIN plan_record_links l ON l.target = 'plan:' || tp.id
      JOIN temp.design_groups s ON s.document = l.document AND s.position = l.position
      LEFT JOIN temp.design_page sp ON sp.document = s.document AND sp.position = s.position
      WHERE sp.node IS NULL AND ${onceDefined}
  )`;
  // The groups most linked with the page are drawn; the rest are summed.
  const linked = db
    .prepare(
      `WITH ${touching} SELECT there, COUNT(*) AS n FROM touch
       WHERE there <> '${MORE}' AND there NOT LIKE 'plan:%'
       GROUP BY there ORDER BY n DESC, there LIMIT ${LINKED_GROUPS}`,
    )
    .all(group)
    .map((r) => String(r.there));
  const edges = new Map<string, DesignEdge>();
  for (const r of db
    .prepare(
      `WITH ${touching},
       drawn(there) AS (SELECT value FROM json_each(?2))
       SELECT here, kind, out, COUNT(*) AS n,
         CASE WHEN there = '${MORE}' OR there LIKE 'plan:%'
           OR there IN (SELECT there FROM drawn) THEN there ELSE '${OTHERS}' END AS place
       FROM touch GROUP BY here, kind, out, place`,
    )
    .all(group, JSON.stringify(linked))) {
    const here = String(r.here),
      there = String(r.place);
    if (Number(r.out)) addEdge(edges, here, there, String(r.kind), Number(r.n));
    else addEdge(edges, there, here, String(r.kind), Number(r.n));
  }
  // Parts: a parent on the page, on another page of the group, or (for a
  // parent defined more than once, unresolved) none.
  const parentOf = db.prepare(
    `SELECT COALESCE(pg.node, CASE WHEN t.grp = ? THEN '${MORE}' ELSE t.grp END) AS there
     FROM temp.design_groups t
     LEFT JOIN temp.design_page pg ON pg.document = t.document AND pg.position = t.position
     WHERE t.id = ? AND ${onceDefined}`,
  );
  page.forEach((r, i) => {
    if (typeof r.parent !== "string") return;
    const there = parentOf.get(group, r.parent.slice(5))?.there;
    if (typeof there === "string")
      addEdge(edges, nodes[i]!.id, there, "part of", 1);
  });
  const ends = new Set([...edges.values()].flatMap((e) => [e.from, e.to]));
  const size = db.prepare(
    "SELECT COUNT(*) AS n FROM temp.design_groups WHERE grp = ?",
  );
  for (const grp of linked)
    if (ends.has(grp))
      nodes.push(groupNode(db, grp, Number(size.get(grp)?.n ?? 0), 0));
  if (ends.has(OTHERS))
    nodes.push({
      id: OTHERS,
      label: "Other groups",
      detail: `Groups beyond the ${LINKED_GROUPS} most connected to this page`,
      type: "more",
      records: 0,
      codeLinks: 0,
    });
  const nextOffset = offset + PAGE < total ? offset + PAGE : null;
  if (total > page.length || ends.has(MORE))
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
 * revision's plan rows. A store whose rows or their tables are not there
 * yet (an older store) is not current, never an empty plan. */
export async function designGraphLevel(
  architecture: ArchitectureAccess,
  group: string,
  offset: number,
): Promise<DesignGraphAnswer> {
  const store = await architectureAccess.open(architecture);
  if (!store) return { planned: false };
  const db = store.db;
  if (
    !hasTable(db, "plan_records") ||
    !hasTable(db, "plan_record_links") ||
    !planRowsFresh(db)
  )
    return { planned: true, current: false };
  if (!db.prepare("SELECT 1 FROM plan_records LIMIT 1").get())
    return { planned: false };
  return {
    planned: true,
    current: true,
    level: group
      ? designGraphGroup(db, group, offset)
      : designGraphTop(db, offset),
  };
}
