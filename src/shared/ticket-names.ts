// SPDX-License-Identifier: MIT
/** The tickets of a tracker that a record is about, by name alone
 * (`SHOP-142`, `#12`): nothing is fetched, and no tracker is known. They are
 * kept in the record's field `tickets`, which earlier releases keep as it is. */
import { z } from "zod";

export const mostTickets = 20;
export const ticketSchema = z
  .string()
  .regex(
    /^[^\s\p{C}]{1,100}$/u,
    "A ticket is a name of 1–100 characters without spaces, such as SHOP-142",
  );
const ticketsSchema = z.array(ticketSchema).min(1).max(mostTickets);
/** A plan can use the field for something else: then it names none. */
export const ticketsOf = (item: Record<string, unknown>): string[] =>
  item.tickets === undefined
    ? []
    : (ticketsSchema.safeParse(item.tickets).data ?? []);

export const sameTicket = (a: string, b: string) =>
  a.toLowerCase() === b.toLowerCase();
/** The names in what somebody typed, with a space or a comma between two; one
 * that is there twice counts once. */
export function namesTyped(words: string): string[] {
  const names: string[] = [];
  for (const typed of words.split(/\s+/)) {
    const name = typed.replace(/[,;]+$/, "");
    if (name && !names.some((one) => sameTicket(one, name))) names.push(name);
  }
  return names;
}
/** Why they cannot be the tickets of a record; none if they can. */
export function wrongTickets(names: readonly string[]): string | undefined {
  if (names.length > mostTickets)
    return `A record names at most ${mostTickets} tickets.`;
  return names.every((name) => ticketSchema.safeParse(name).success)
    ? undefined
    : "The name of a ticket has at most 100 characters.";
}
