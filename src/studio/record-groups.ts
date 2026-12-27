// SPDX-License-Identifier: MIT
// What each record of the plan belongs to: the top-level record it is part
// of, or none.
import { hash } from "../shared/identity.js";

/** Lists each row of `records` (document, position, id, kind, parent) with its
 * group. A root is one if it is a module or has a direct child: decided once at
 * the root instead of counting every tree after the walk. The parts of a
 * missing parent start new trees. If duplicate IDs put a row in several trees,
 * the first root in document and position order has it. */
export const groupsOf = (records: string) => `WITH RECURSIVE
tree(document, position, id, grp, root_document, root_position) AS (
  SELECT p.document, p.position, p.id,
    CASE WHEN p.kind = 'module' OR ('plan:' || p.id) IN (SELECT parent FROM ${records})
      THEN 'plan:' || p.id ELSE '' END,
    p.document, p.position
  FROM ${records} p
  WHERE p.parent IS NULL
    OR NOT EXISTS (SELECT 1 FROM ${records} q WHERE q.id = substr(p.parent, 6))
  UNION
  SELECT p.document, p.position, p.id, tree.grp, tree.root_document, tree.root_position
  FROM tree JOIN ${records} p ON p.parent = 'plan:' || tree.id
)
SELECT document, position, grp FROM tree ORDER BY root_document, root_position`;

/** A plan row's node ID: its entity ID, qualified by its place as the index
 * qualifies an ID defined more than once (`plan:R1@…`). */
export const recordNode = (
  id: string,
  document: string,
  position: number,
  repeated: boolean,
) =>
  "plan:" +
  id +
  (repeated ? "@" + hash(JSON.stringify([document, ["items", position]])) : "");
