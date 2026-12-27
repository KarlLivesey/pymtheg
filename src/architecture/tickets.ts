// SPDX-License-Identifier: MIT
/** Tickets put on a record and taken off it, and the record one leads to. */
import {
  mostTickets,
  ticketSchema,
  ticketsOf,
} from "../shared/ticket-names.js";
import { PlanVersionError } from "./plan-versions.js";
import type { PlanRecords } from "./plan-records-read.js";
import type { PlanItem } from "./schema.js";

const same = (a: string, b: string) => a.toLowerCase() === b.toLowerCase();

/** Takes tickets off a record and puts others on; one it has stays as it is
 * written there. */
export function changeTickets(
  record: PlanItem,
  add: readonly string[] = [],
  drop: readonly string[] = [],
) {
  if (!add.length && !drop.length) return;
  const refuse = (why: string) =>
    new PlanVersionError(
      "invalid-input",
      `${record.id} ${why}. Nothing was saved.`,
      [record.id],
    );
  const tickets = ticketsOf(record);
  if (record.tickets !== undefined && !tickets.length)
    throw refuse("already uses tickets for other data");
  for (const gone of drop) {
    const at = tickets.findIndex((one) => same(one, gone));
    if (at < 0) throw refuse(`does not name the ticket ${gone}`);
    tickets.splice(at, 1);
  }
  for (const one of add) {
    if (!ticketSchema.safeParse(one).success)
      throw refuse(
        `cannot name the ticket ${JSON.stringify(one)}: a name has 1–100 characters and no spaces, such as SHOP-142`,
      );
    if (!tickets.some((has) => same(has, one))) tickets.push(one);
  }
  if (tickets.length > mostTickets)
    throw refuse(`would name more than ${mostTickets} tickets`);
  if (tickets.length) record.tickets = tickets;
  else delete record.tickets;
}

/** The record that a ticket's name leads to, if one alone names it. */
export function recordOfTicket(
  records: PlanRecords,
  ticket: string,
): PlanItem | undefined {
  const found: PlanItem[] = [];
  for (const record of records.all())
    if (ticketsOf(record).some((one) => same(one, ticket))) found.push(record);
  if (found.length < 2) return found[0];
  const shown = found.slice(0, 20),
    more = found.length - shown.length;
  throw new PlanVersionError(
    "invalid-input",
    `${found.length} records name the ticket ${ticket}: ${shown.map(({ id, title }) => `${id} ${title}`).join("; ")}${more ? `; and ${more} more` : ""}. Read one of them by its ID.`,
    shown.map(({ id }) => id),
  );
}
