// SPDX-License-Identifier: MIT
/** How a ticket's name becomes an address: by patterns that somebody gives
 * (`SHOP-*` → `https://tracker.example/browse/{name}`). No tracker is known. */
import { z } from "zod";
import { ticketSchema } from "./ticket-names.js";

const filled = (address: string, name: string, star: string) =>
  new URL(
    address
      .replaceAll("{name}", () => encodeURIComponent(name))
      .replaceAll("{*}", () => encodeURIComponent(star)),
  );
/** Why an address cannot be one; none if it can. */
export function wrongAddress(address: string): string | undefined {
  if (!/\{(name|\*)\}/.test(address))
    return "has to say where the ticket goes: {name} for the whole name, {*} for what the star stands for";
  // Printed as it stands, none of these may break the line or hide a part.
  if (/[\s\p{C}]/u.test(address))
    return "must have no spaces or hidden characters";
  try {
    const one = filled(address, "a", "a"),
      other = filled(address, "b", "b");
    if (!["http:", "https:"].includes(one.protocol))
      return "has to begin with https:// or http://";
    if (one.username || one.password) return "must have no user or password";
    // Else a ticket's name could say which server is asked.
    if (one.origin !== other.origin)
      return "can have the ticket only after the server's name";
  } catch {
    return "is no address";
  }
  return undefined;
}
export const patternSchema = ticketSchema.regex(
  /^[^*]*\*[^*]*$/,
  "A pattern is a ticket's name with one star, such as SHOP-*",
);
export const addressesSchema = z.record(
  patternSchema,
  z
    .string()
    .max(2000)
    .refine((address) => !wrongAddress(address)),
);

/** One of them, and whether everybody with the repository has it. */
export interface TicketPattern {
  name: string;
  address: string;
  from: "machine" | "project";
}
/** The address of a ticket. This machine's patterns come before the
 * project's, and then the longest that fits. */
export function ticketAddress(
  ticket: string,
  patterns: readonly TicketPattern[],
): { address: string; from: TicketPattern["from"] } | undefined {
  const fitting = patterns
    .flatMap((pattern) => {
      const [before = "", after = ""] = pattern.name.toLowerCase().split("*"),
        name = ticket.toLowerCase();
      return name.length > before.length + after.length &&
        name.startsWith(before) &&
        name.endsWith(after)
        ? [{ ...pattern, before, after }]
        : [];
    })
    .sort(
      (a, b) =>
        Number(a.from === "project") - Number(b.from === "project") ||
        b.name.length - a.name.length,
    )[0];
  if (!fitting) return undefined;
  const { address, from, before, after } = fitting;
  const star = ticket.slice(before.length, ticket.length - after.length);
  return { address: filled(address, ticket, star).href, from };
}
