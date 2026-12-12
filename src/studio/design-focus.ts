// SPDX-License-Identifier: MIT
import { planRecord, readFresh } from "../architecture/plan-rows.js";
import { storeActiveRevisionId } from "../architecture/store.js";
import { functionDesignOf } from "../architecture/function-design.js";
import { StudioError } from "./errors.js";
import {
  open,
  type ArchitectureAccess,
} from "./service-architecture-access.js";

export interface Neighbour {
  id: string;
  title: string;
  kind: string;
  relation: string;
  unresolved: boolean;
}

const pageSize = 20;

/** Resolve the selected record and one page on each side from one snapshot.
 * A link can cross any number of group pages. Never infer callers from impact. */
export async function designFocus(
  access: ArchitectureAccess,
  id: string,
  incoming: number,
  outgoing: number,
  group = "",
) {
  const store = await open(access);
  if (!store) throw new StudioError(404, "No saved design.");
  const db = store.db;
  return readFresh(db, (fresh) => {
    const revision = storeActiveRevisionId(store);
    if (!fresh || !revision)
      throw new StudioError(409, "The design index is out of date.");
    const lookup = db.prepare(
      "SELECT title, kind FROM plan_records WHERE id = ? LIMIT 2",
    );
    const resolve = (key: string, relation: string): Neighbour => {
      const rows = lookup.all(key.slice(5));
      const found = rows.length === 1 ? rows[0] : undefined;
      return {
        id: key,
        title: String(found?.title ?? key.slice(5)),
        kind: String(found?.kind ?? "missing or ambiguous"),
        relation,
        unresolved: !found,
      };
    };
    const item = planRecord(db, id.slice(5));
    if (!item || resolve(id, "").unresolved)
      throw new StudioError(
        404,
        "This record is missing or has several definitions. Open Architecture to check it.",
      );
    function page(query: string, offset: number) {
      const rows = db
        .prepare(
          query + " ORDER BY priority, relation, neighbour LIMIT ? OFFSET ?",
        )
        .all({ id }, pageSize + 1, offset);
      let previous = offset ? Math.max(0, offset - pageSize) : null;
      // A saved offset can outlive several pages. Only count when the
      // requested page is empty and its predecessor might also be gone.
      if (!rows.length && offset > pageSize) {
        const count = db
          .prepare(`SELECT COUNT(*) AS n FROM (${query})`)
          .get({ id });
        const total = Number(count!.n);
        previous = total ? Math.floor((total - 1) / pageSize) * pageSize : 0;
      }
      return {
        previous,
        items: rows
          .slice(0, pageSize)
          .map((r) => resolve(String(r.neighbour), String(r.relation))),
        next: rows.length > pageSize ? offset + pageSize : null,
      };
    }
    return {
      id,
      revision,
      // The return destination can be unrelated to the current record.
      // Look it up in the same snapshot, even after crossing module boundaries.
      rootTitle: group ? resolve(group, "").title : undefined,
      title: item.title,
      kind: item.kind,
      path: item.location?.path,
      symbol: item.location?.symbol,
      signature: item.location?.signature,
      detail: item.detail,
      functionDesign: functionDesignOf(item),
      acceptance: item.acceptance,
      parent: item.parent ? resolve(item.parent, "part of") : null,
      incoming: page(
        `SELECT source AS neighbour, kind AS relation, kind <> 'calls' AS priority
        FROM plan_record_links WHERE target = $id`,
        incoming,
      ),
      outgoing: page(
        `SELECT target AS neighbour, kind AS relation, kind <> 'calls' AS priority
        FROM plan_record_links WHERE source = $id AND substr(target,1,5)='plan:'
        UNION ALL SELECT 'plan:' || id, 'contains', 0 FROM plan_records WHERE parent = $id`,
        outgoing,
      ),
    };
  });
}

export type DesignFocus = Awaited<ReturnType<typeof designFocus>>;
