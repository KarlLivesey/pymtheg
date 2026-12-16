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
import { readFresh } from "../architecture/plan-rows.js";
import { hash } from "../shared/identity.js";
import { designPageSize } from "./protocol.js";
import { StudioError } from "./errors.js";
import type { ArchitectureAccess } from "./service-architecture-access.js";
import * as architectureAccess from "./service-architecture-access.js";

/** Groups shown at the top level; the others are one `OTHERS` node. */
export const GROUP_LIMIT = designPageSize;
/** Records shown of one group at a time. */
export const PAGE = designPageSize;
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
  conflict?: boolean;
  /** The root record kind of a group, if it has one. */
  rootKind?: string;
  /** Explicit links between records in this group, with one target per
   * kind to explore directly, even if it is on another page. */
  internal?: { kind: string; count: number; target: string }[];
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
  /** A unique root, even on a page that does not include its record. */
  rootKind?: string;
  rootTitle?: string;
  nodes: DesignNode[];
  edges: DesignEdge[];
  /** Groups (top level) or records (a group) in all. */
  total: number;
  offset: number;
  /** Where the next page starts, or null when this is the last. */
  nextOffset: number | null;
}

/**
 * A root is a group if it is a module or has a direct child. Decide that
 * once at the root instead of counting every tree after the walk. Other
 * roots belong to their folder. A missing parent starts a new tree.
 * If duplicate IDs put a row in several trees, keep the first root in
 * document and position order.
 */
const groups = `WITH RECURSIVE
tree(document, position, id, grp, root_document, root_position) AS (
  SELECT p.document, p.position, p.id,
    CASE WHEN p.kind = 'module' OR ('plan:' || p.id) IN (SELECT parent FROM plan_records)
      THEN 'plan:' || p.id
      ELSE 'folder:' || rtrim(p.document, replace(p.document, '/', '')) END,
    p.document, p.position
  FROM plan_records p
  WHERE p.parent IS NULL
    OR NOT EXISTS (SELECT 1 FROM plan_records q WHERE q.id = substr(p.parent, 6))
  UNION
  SELECT p.document, p.position, p.id, tree.grp, tree.root_document, tree.root_position
  FROM tree JOIN plan_records p ON p.parent = 'plan:' || tree.id
)
INSERT OR IGNORE INTO temp.design_groups
SELECT document, position, id, grp FROM tree ORDER BY root_document, root_position`;

const dropGroups =
  "DROP TABLE IF EXISTS temp.design_group_snapshot; DROP TABLE IF EXISTS temp.design_groups";

/**
 * Runs `use` with each row's group (`groups`) in the temp table
 * `design_groups`, keyed by place and indexed by ID and by group. Studio
 * can reuse it inside readFresh while the plan rows name the same snapshot.
 * Keep that marker in SQLite too, so a rollback restores both together.
 * Unversioned reads build their own groups and leave nothing behind.
 */
function withGroups<T>(db: DatabaseSync, use: () => T, reuse = false): T {
  let keep = false;
  try {
    if (!reuse || !groupsCurrent(db)) {
      db.exec(
        `${dropGroups};
         CREATE TEMP TABLE design_groups (document TEXT, position INTEGER, id TEXT NOT NULL, grp TEXT NOT NULL, PRIMARY KEY (document, position)) WITHOUT ROWID;
         ${groups};
         CREATE INDEX temp.design_groups_id ON design_groups (id, grp);
         CREATE INDEX temp.design_groups_grp ON design_groups (grp);`,
      );
      if (reuse)
        db.exec(
          "CREATE TEMP TABLE design_group_snapshot AS SELECT value AS snapshot FROM meta WHERE key = 'plan_rows'",
        );
    }
    keep = reuse;
    return use();
  } finally {
    if (!keep) db.exec(dropGroups);
    db.exec(
      "DROP TABLE IF EXISTS temp.design_page; DROP TABLE IF EXISTS temp.design_shown",
    );
  }
}

function groupsCurrent(db: DatabaseSync): boolean {
  return (
    !!db
      .prepare(
        "SELECT 1 FROM sqlite_temp_master WHERE name = 'design_group_snapshot'",
      )
      .get() &&
    !!db
      .prepare(
        "SELECT 1 FROM temp.design_group_snapshot WHERE snapshot = (SELECT value FROM meta WHERE key = 'plan_rows')",
      )
      .get()
  );
}

/** A link's target row, when it names a record defined once: a reference to
 * an ID defined more than once is unresolved, as the index leaves it. */
const onceDefined =
  "(SELECT COUNT(*) FROM temp.design_groups d WHERE d.id = t.id) = 1";

/** Active code links by record row (`coded`: place, ID, group, count), for
 * IDs defined once: a link to an ID defined more than once is unresolved, as
 * the index leaves it, and counts for none of its definitions. */
const codeLinkCounts = `links AS (
  SELECT CASE WHEN substr(json_extract(key, '$[0]'), 1, 5) = 'plan:'
      THEN substr(json_extract(key, '$[0]'), 6)
      ELSE json_extract(key, '$[0]') END AS record,
    COUNT(*) AS n
  FROM code_links WHERE removed = 0 GROUP BY 1
),
coded AS (
  SELECT t.document, t.position, t.id, t.grp, links.n
  FROM links JOIN temp.design_groups t ON t.id = links.record
  WHERE ${onceDefined}
)`;

const hasTable = (db: DatabaseSync, name: string) =>
  !!db.prepare("SELECT 1 FROM sqlite_master WHERE name = ?").get(name);

/** Code link counts by `key` from a query over `coded` (after `also`, more
 * common table expressions); none without the code links table. */
function codeLinksBy(
  db: DatabaseSync,
  also: string,
  query: string,
  ...args: (string | number)[]
): Map<string, number> {
  if (!hasTable(db, "code_links")) return new Map();
  return new Map(
    db
      .prepare(`WITH ${codeLinkCounts}${also ? ", " + also : ""} ${query}`)
      .all(...args)
      .map((r) => [String(r.key), Number(r.n)]),
  );
}

function groupRoot(db: DatabaseSync, group: string) {
  if (!group.startsWith("plan:")) return;
  const rows = db
    .prepare("SELECT kind, title FROM plan_records WHERE id = ? LIMIT 2")
    .all(group.slice(5));
  return rows.length === 1 ? rows[0] : undefined;
}

/** A group's name and what it holds. */
function groupNode(
  db: DatabaseSync,
  grp: string,
  records: number,
  codeLinks: number,
): DesignNode {
  const count = records === 1 ? "1 record" : records + " records";
  if (grp.startsWith("folder:")) {
    const folder = grp.slice(7).replace(/\/$/, "") || "(top)";
    return {
      id: grp,
      label: `Loose records in ${folder}`,
      detail: `${count} without parts`,
      type: "group",
      records,
      codeLinks,
    };
  }
  const root = groupRoot(db, grp);
  return {
    id: grp,
    label: root ? String(root.title) : grp.slice(5),
    ...(root ? { rootKind: String(root.kind) } : {}),
    detail: `${root ? String(root.kind) : "record"} ${grp.slice(5)} · ${count}`,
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
 * by kind. Connections are summed in SQL with every group not shown as
 * `OTHERS`, so what is read grows with the groups shown, not the graph.
 */
export function designGraphTop(
  db: DatabaseSync,
  offset = 0,
  anchor = "",
): DesignLevel {
  return withGroups(db, () => topLevel(db, offset, anchor));
}

// Count groups ahead of the breadcrumb target in the overview's order.
// If the group disappeared, the join is empty and we open the first page.
function groupOffset(db: DatabaseSync, anchor: string): number {
  const row = db
    .prepare(
      `WITH sizes AS (SELECT grp, COUNT(*) AS n FROM temp.design_groups GROUP BY grp)
     SELECT COUNT(*) AS ahead FROM sizes s JOIN sizes target ON target.grp = ?
     WHERE s.n > target.n OR (s.n = target.n AND s.grp < target.grp)`,
    )
    .get(anchor);
  return Math.floor(Number(row?.ahead) / GROUP_LIMIT) * GROUP_LIMIT;
}

function topLevel(
  db: DatabaseSync,
  requested: number,
  anchor: string,
): DesignLevel {
  const offset = anchor ? groupOffset(db, anchor) : requested;
  // The page's groups, and the totals, from SQL: nothing per group beyond
  // the page is read.
  const shown = db
    .prepare(
      "SELECT grp, COUNT(*) AS n FROM temp.design_groups GROUP BY grp ORDER BY n DESC, grp LIMIT ? OFFSET ?",
    )
    .all(GROUP_LIMIT, offset)
    .map((r) => [String(r.grp), Number(r.n)] as const);
  const totals = db
    .prepare(
      "SELECT COUNT(DISTINCT grp) AS groups, COUNT(*) AS records FROM temp.design_groups",
    )
    .get();
  const groups = Number(totals?.groups ?? 0),
    records = Number(totals?.records ?? 0);
  db.exec(
    "CREATE TEMP TABLE design_shown (grp TEXT PRIMARY KEY) WITHOUT ROWID",
  );
  const show = db.prepare("INSERT INTO temp.design_shown VALUES (?)");
  for (const [grp] of shown) show.run(grp);
  const code = codeLinksBy(
    db,
    "",
    `SELECT COALESCE(s.grp, '${OTHERS}') AS key, SUM(c.n) AS n
     FROM coded c LEFT JOIN temp.design_shown s ON s.grp = c.grp GROUP BY 1`,
  );
  const nodes = shown.map(([grp, n]) =>
    groupNode(db, grp, n, code.get(grp) ?? 0),
  );
  const byGroup = new Map(nodes.map((node) => [node.id, node]));
  const folded = groups - shown.length;
  const edges = new Map<string, DesignEdge>();
  let among = 0;
  // The overview scans all links. Collect ambiguous IDs once instead of
  // counting definitions for every target. design_groups.id is never null.
  // Keep internal links only for visible groups. OTHERS counts connections
  // between folded groups, never links inside any one of them.
  for (const r of db
    .prepare(
      `SELECT COALESCE(sa.grp, '${OTHERS}') AS source,
         COALESCE(st.grp, '${OTHERS}') AS target, l.kind, COUNT(*) AS n,
         MIN(CASE WHEN sa.grp = st.grp THEN l.target END) AS example
       FROM plan_record_links l
       JOIN temp.design_groups a ON a.document = l.document AND a.position = l.position
       JOIN temp.design_groups t ON substr(l.target, 1, 5) = 'plan:' AND t.id = substr(l.target, 6)
       LEFT JOIN temp.design_shown sa ON sa.grp = a.grp
       LEFT JOIN temp.design_shown st ON st.grp = t.grp
       WHERE (a.grp <> t.grp OR (sa.grp IS NOT NULL AND a.id <> t.id))
         AND t.id NOT IN (
         SELECT id FROM temp.design_groups GROUP BY id HAVING COUNT(*) > 1
       )
       GROUP BY 1, 2, 3`,
    )
    .all()) {
    const from = String(r.source),
      to = String(r.target);
    if (from === OTHERS && to === OTHERS) among += Number(r.n);
    else if (from === to) {
      const node = byGroup.get(from)!;
      (node.internal ??= []).push({
        kind: String(r.kind),
        count: Number(r.n),
        target: String(r.example),
      });
    } else addEdge(edges, from, to, String(r.kind), Number(r.n));
  }
  if (folded)
    nodes.push({
      id: OTHERS,
      label: `${folded} other groups`,
      detail:
        `${offset > 0 ? "Earlier and later" : "Later"} groups` +
        (among ? ` · ${among} connections among them` : ""),
      type: "more",
      records: records - shown.reduce((t, [, n]) => t + n, 0),
      codeLinks: code.get(OTHERS) ?? 0,
    });
  return {
    group: null,
    nodes,
    edges: [...edges.values()],
    total: groups,
    offset,
    nextOffset: offset + GROUP_LIMIT < groups ? offset + GROUP_LIMIT : null,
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
 * page's edges are bounded by its nodes, never by its links. Every node
 * standing for records carries their counts.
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
      ...(Number(r.repeated) === 1 ? { conflict: true } : {}),
      records: 1,
      codeLinks: 0,
    };
  });
  // Code links: each page record's, and the rest of the group's (`MORE`).
  const code = codeLinksBy(
    db,
    "",
    `SELECT COALESCE(pg.node, '${MORE}') AS key, SUM(c.n) AS n
     FROM coded c LEFT JOIN temp.design_page pg
       ON pg.document = c.document AND pg.position = c.position
     WHERE c.grp = ? GROUP BY 1`,
    group,
  );
  for (const node of nodes) node.codeLinks = code.get(node.id) ?? 0;
  // Each link that touches the page, by its page node, its kind, the place
  // of its other end (`there`, which `at` says is a page node, this group's
  // other pages or another group) and whether it leaves the page (`out`).
  // CROSS JOIN keeps SQLite on the small page first. Look up outgoing
  // links by document and position, incoming links by target, without
  // scanning the whole link index for each aggregate below.
  // Link ordinals start at zero. Giving SQLite the full ordinal range
  // selects the (document, position, ordinal) key over a document scan.
  const touching = `touch(here, kind, there, at, out) AS (
      SELECT pg.node, l.kind,
        COALESCE(tp.node, CASE WHEN t.grp = ?1 THEN '${MORE}' ELSE t.grp END),
        CASE WHEN tp.node IS NOT NULL THEN 'page'
          WHEN t.grp = ?1 THEN 'more' ELSE 'group' END, 1
      FROM temp.design_page pg
      CROSS JOIN plan_record_links l
        ON l.document = pg.document AND l.position = pg.position AND l.ordinal >= 0
      CROSS JOIN temp.design_groups t ON substr(l.target, 1, 5) = 'plan:' AND t.id = substr(l.target, 6)
      LEFT JOIN temp.design_page tp ON tp.document = t.document AND tp.position = t.position
      WHERE ${onceDefined}
    UNION ALL
      SELECT t.node, l.kind, CASE WHEN s.grp = ?1 THEN '${MORE}' ELSE s.grp END,
        CASE WHEN s.grp = ?1 THEN 'more' ELSE 'group' END, 0
      FROM temp.design_page t
      CROSS JOIN plan_record_links l ON l.target = 'plan:' || t.id
      CROSS JOIN temp.design_groups s ON s.document = l.document AND s.position = l.position
      LEFT JOIN temp.design_page sp ON sp.document = s.document AND sp.position = s.position
      WHERE sp.node IS NULL AND ${onceDefined}
  )`;
  // The groups most linked with the page are drawn; the rest are summed.
  const linked = db
    .prepare(
      `WITH ${touching} SELECT there, COUNT(*) AS n FROM touch
       WHERE at = 'group' GROUP BY there ORDER BY n DESC, there
       LIMIT ${LINKED_GROUPS}`,
    )
    .all(group)
    .map((r) => String(r.there));
  const drawn = JSON.stringify(linked);
  const edges = new Map<string, DesignEdge>();
  for (const r of db
    .prepare(
      `WITH ${touching}
       SELECT here, kind, out, COUNT(*) AS n,
         CASE WHEN at <> 'group' OR there IN (SELECT value FROM json_each(?2))
           THEN there ELSE '${OTHERS}' END AS place
       FROM touch GROUP BY here, kind, out, place`,
    )
    .all(group, drawn)) {
    const here = String(r.here),
      there = String(r.place);
    if (Number(r.out)) addEdge(edges, here, there, String(r.kind), Number(r.n));
    else addEdge(edges, there, here, String(r.kind), Number(r.n));
  }
  // The groups summed in `OTHERS`: the linked ones not drawn.
  const folded = `folded(grp) AS (
    SELECT DISTINCT there FROM touch
    WHERE at = 'group' AND there NOT IN (SELECT value FROM json_each(?2)))`;
  const others = db
    .prepare(
      `WITH ${touching}, ${folded}
       SELECT COUNT(*) AS groups,
         (SELECT COUNT(*) FROM temp.design_groups g JOIN folded f ON f.grp = g.grp) AS records
       FROM folded`,
    )
    .get(group, drawn);
  // Parts: a part's parent on the page, on another page of the group, or (a
  // parent defined more than once, unresolved) none; and the parts on other
  // pages of each record on this one.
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
  // The page already holds each parent's ID. Joining the groups again
  // can make SQLite scan the whole plan before checking page membership.
  for (const r of db
    .prepare(
      `SELECT t.node, COUNT(*) AS n FROM temp.design_page t
       JOIN plan_records c ON c.parent = 'plan:' || t.id
       LEFT JOIN temp.design_page cp ON cp.document = c.document AND cp.position = c.position
       WHERE cp.node IS NULL AND ${onceDefined} GROUP BY t.node`,
    )
    .all())
    addEdge(edges, MORE, String(r.node), "part of", Number(r.n));
  const ends = new Set([...edges.values()].flatMap((e) => [e.from, e.to]));
  const size = db.prepare(
    "SELECT COUNT(*) AS n FROM temp.design_groups WHERE grp = ?",
  );
  const groupCode = codeLinksBy(
    db,
    "",
    `SELECT grp AS key, SUM(n) AS n FROM coded
     WHERE grp IN (SELECT value FROM json_each(?)) GROUP BY grp`,
    drawn,
  );
  for (const grp of linked)
    if (ends.has(grp))
      nodes.push(
        groupNode(
          db,
          grp,
          Number(size.get(grp)?.n ?? 0),
          groupCode.get(grp) ?? 0,
        ),
      );
  if (ends.has(OTHERS)) {
    const othersCode = codeLinksBy(
      db,
      `${touching}, ${folded}`,
      `SELECT 'others' AS key, SUM(c.n) AS n FROM coded c
       WHERE c.grp IN (SELECT grp FROM folded)`,
      group,
      drawn,
    );
    nodes.push({
      id: OTHERS,
      label: `${Number(others?.groups ?? 0)} other groups`,
      detail: `Groups beyond the ${LINKED_GROUPS} most connected to this page`,
      type: "more",
      records: Number(others?.records ?? 0),
      codeLinks: othersCode.get("others") ?? 0,
    });
  }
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
      codeLinks: code.get(MORE) ?? 0,
    });
  const root = total ? groupRoot(db, group) : undefined;
  return {
    group,
    ...(root
      ? { rootKind: String(root.kind), rootTitle: String(root.title) }
      : {}),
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

/** Locate a card opened from search or a link. Its group may have changed
 * since the card loaded. Resolve the ID and read the page in one snapshot. */
export async function designRecordPage(
  architecture: ArchitectureAccess,
  id: string,
) {
  const store = await architectureAccess.open(architecture);
  if (!store) throw new StudioError(404, "No saved design.");
  const db = store.db;
  return readFresh(db, (fresh) => {
    if (!fresh || !hasTable(db, "plan_record_links"))
      throw new StudioError(409, "The design index is out of date.");
    const rows = db
      .prepare(
        "SELECT document, position FROM plan_records WHERE id = ? LIMIT 2",
      )
      .all(id.slice(5));
    if (rows.length !== 1)
      throw new StudioError(
        404,
        "This record is missing or has several definitions. Open Architecture to check it.",
      );
    const document = String(rows[0]!.document);
    const position = Number(rows[0]!.position);
    return withGroups(
      db,
      () => {
        const row = db
          .prepare(
            "SELECT grp FROM temp.design_groups WHERE document = ? AND position = ?",
          )
          .get(document, position);
        if (!row)
          throw new StudioError(
            409,
            "This record has no group. Check its parents in Architecture.",
          );
        const group = String(row.grp);
        // The same order as groupLevel, including records in other documents.
        const ahead = db
          .prepare(
            "SELECT COUNT(*) AS n FROM temp.design_groups WHERE grp = ? AND (document, position) < (?, ?)",
          )
          .get(group, document, position);
        const offset = Math.floor(Number(ahead?.n) / PAGE) * PAGE;
        const level = groupLevel(db, group, offset);
        const label =
          level.rootTitle ?? groupNode(db, group, level.total, 0).label;
        return { group, label, level };
      },
      true,
    );
  });
}

export type DesignRecordPage = Awaited<ReturnType<typeof designRecordPage>>;

/** The top level (no `group`) or one group's page, from the active
 * revision's plan rows. A store whose rows or their tables are not there
 * yet (an older store) is not current, never an empty plan. */
export async function designGraphLevel(
  architecture: ArchitectureAccess,
  group: string,
  offset: number,
  anchor = "",
): Promise<DesignGraphAnswer> {
  const store = await architectureAccess.open(architecture);
  if (!store) return { planned: false };
  const db = store.db;
  return readFresh(db, (fresh) => {
    if (!fresh || !hasTable(db, "plan_record_links"))
      return { planned: true, current: false };
    if (!db.prepare("SELECT 1 FROM plan_records LIMIT 1").get())
      return { planned: false };
    return {
      planned: true,
      current: true,
      level: withGroups(
        db,
        () =>
          group ? groupLevel(db, group, offset) : topLevel(db, offset, anchor),
        true,
      ),
    };
  });
}
