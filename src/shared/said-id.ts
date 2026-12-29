// SPDX-License-Identifier: MIT
/** A record's ID as one would say it: one of the plan by its ID alone, one of
 * a design with what it is ("function closeDay"). */
export const saidId = (id: string) =>
  id.startsWith("plan:") ? id.slice("plan:".length) : id.replace(":", " ");
