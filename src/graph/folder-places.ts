// SPDX-License-Identifier: MIT
// Where the links that leave a folder lead, and where those into it come
// from: by the place that a person would name. From `src/orders` the file
// `src/admin/list.ts` is in `src/admin`, and `web/page.ts` in `web`: the
// outermost folder that does not hold both. Read from the counted pairs of
// files (store-folders.ts), whose number is that of the files, not of links.
import {
  checkedPath,
  folderBounds,
  folderRange,
  type FolderRollup,
} from "./store-folders.js";
import type { LinkClass } from "./store-view.js";

export interface FolderPlaceRow {
  place: string;
  file: string;
  /** The folder's own entry at the other end, by its first path segment. */
  child: string;
  links: number;
}

/** The outermost folder or file of `column` that is not one above `dir`, as
 * SQL: the first step after the longest way that both share. */
function placeOf(column: string, dir: string) {
  const values: Record<string, string | number> = {};
  const steps = dir.split("/").slice(0, -1);
  const above = steps.map((_, i) => steps.slice(0, i + 1).join("/")).reverse();
  const firstStep = (after: number) => {
    const rest = `substr(${column},${after + 1})`;
    return `CASE WHEN instr(${rest},'/')>0
      THEN substr(${column},1,${after}+instr(${rest},'/')-1) ELSE ${column} END`;
  };
  const cases = above.map((folder, i) => {
    const { prefix, end } = folderRange(folder);
    values[`from${i}`] = prefix;
    values[`to${i}`] = end;
    // SQLite substr counts Unicode code points.
    return `WHEN ${column}>=:from${i} AND ${column}<:to${i} THEN ${firstStep([...prefix].length)}`;
  });
  return {
    sql: cases.length
      ? `CASE ${cases.join(" ")} ELSE ${firstStep(0)} END`
      : firstStep(0),
    values,
  };
}

/** The links between a folder and the files outside it, `in` or `out` of it,
 * by place, file and entry, in the order of place and file. */
export function* folderPlaces(
  rollup: FolderRollup,
  asked: string,
  direction: "in" | "out",
  check?: () => void,
): Generator<FolderPlaceRow> {
  const dir = checkedPath(asked);
  // Nothing lies outside the project.
  if (!dir) return;
  const letGo = rollup.hold?.();
  try {
    const { values, inside, childOf } = folderBounds(dir);
    const [own, other] = direction === "in" ? ["dst", "src"] : ["src", "dst"];
    const place = placeOf(other, dir);
    check?.();
    const rows = rollup.db.prepare(
      `SELECT ${place.sql} AS place,${other} AS file,${childOf(own)} AS child,sum(n) AS links
       FROM ${rollup.pairs ?? "graph_rollup_pairs"}
       WHERE ${inside(own)} AND ${other} IS NOT NULL AND NOT (${inside(other)})
       GROUP BY 1,2,3 ORDER BY 1,2`,
    );
    rows.setReturnArrays(true);
    for (const row of rows.iterate({ ...values, ...place.values })) {
      check?.();
      const [where, file, child, links] = row as unknown as [
        string,
        string,
        string,
        number,
      ];
      yield { place: where, file, child, links };
    }
  } finally {
    letGo?.();
  }
}

/** The folder's links that reach no declaration of the project, by entry. */
export function folderOpenCounts(
  rollup: FolderRollup,
  dir: string,
): { child: string; kind: string; class: LinkClass; links: number }[] {
  const { values, inside, childOf } = folderBounds(checkedPath(dir));
  const letGo = rollup.hold?.();
  try {
    return rollup.db
      .prepare(
        `SELECT ${childOf("src")} AS child,kind,class,sum(n) AS links
         FROM ${rollup.pairs ?? "graph_rollup_pairs"}
         WHERE ${inside("src")} AND dst IS NULL GROUP BY 1,2,3`,
      )
      .all(values)
      .map((row) => ({
        child: row.child as string,
        kind: row.kind as string,
        class: row.class as LinkClass,
        links: Number(row.links),
      }));
  } finally {
    letGo?.();
  }
}
