// SPDX-License-Identifier: MIT
/** The tickets a record names. One with an address opens in a tab of its own;
 * where the repository brought that address, it is written out: it can lead
 * anywhere, and the person decides. */
import {
  ticketAddress,
  type TicketPattern,
} from "../../../src/shared/ticket-address";

export function Tickets({
  names,
  patterns = [],
}: {
  names: readonly string[];
  patterns?: readonly TicketPattern[] | undefined;
}) {
  if (!names.length) return null;
  return (
    <section className="inspector-links" aria-labelledby="record-tickets">
      <h3 id="record-tickets">{names.length > 1 ? "Tickets" : "Ticket"}</h3>
      <ul>
        {names.map((name) => {
          const found = ticketAddress(name, patterns);
          return (
            <li key={name}>
              {found ? (
                <a
                  className="text-link"
                  href={found.address}
                  title={found.address}
                  target="_blank"
                  rel="noopener noreferrer"
                >
                  {name}
                </a>
              ) : (
                name
              )}
              {found?.from === "project" && (
                <small className="ticket-address">
                  From the project: {found.address}
                </small>
              )}
            </li>
          );
        })}
      </ul>
    </section>
  );
}
