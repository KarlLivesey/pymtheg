// SPDX-License-Identifier: MIT
// How links are found by the symbol at either end, during a first index and
// after it. Symbol ids are hashes, so a new entry of the full source and
// target indexes lands on a random page, and once those outgrow the page
// cache that is most of what writing a link costs. A first index goes without
// them. It keeps small indexes on a few digits of each id instead, whose
// entries are appended to a few thousand pages that stay cached, and builds
// the full ones once, from sorted rows, as it finishes.

/** The digits of a symbol id ("symbol:<hash>") the small indexes hold. */
const digits = (id: string) => `substr(${id},8,3)`;

/**
 * SQL for the links whose `column` (source or target) is the symbol `id`, a
 * column or a parameter; a `?` is bound twice. SQLite picks the full index
 * where there is one, and the small one during a first index.
 */
export const linkEnd = (column: string, id: string): string =>
  `${column}=${id} AND ${digits(column)}=${digits(id)}`;

const ends = ["source", "target"];
/** The full indexes, which a first index builds as it finishes. */
export const endIndexes = ends.map((end) => `graph_link_${end}`);
/** The small ones, there only until then. */
export const firstRunIndexes = ends.map((end) => `graph_link_${end}_digits`);
export const createFirstRunIndexes = ends
  .map(
    (end, i) =>
      `CREATE INDEX ${firstRunIndexes[i]} ON graph_links(${digits(end)}) WHERE ${end} IS NOT NULL;`,
  )
  .join("\n");
export const dropFirstRunIndexes = firstRunIndexes
  .map((name) => `DROP INDEX IF EXISTS ${name};`)
  .join("\n");
