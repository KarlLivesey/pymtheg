// SPDX-License-Identifier: MIT
/** The tickets a record names, with a space between two. One with an address
 * opens in a tab of its own; where the repository brought that address, it is
 * written out: it can lead anywhere, and the person decides. */
import {
  ticketAddress,
  type TicketPattern,
} from "../../../src/shared/ticket-address";

export const Tickets = ({
  names,
  patterns = [],
}: {
  names: string;
  patterns?: readonly TicketPattern[] | undefined;
}) => (
  <ul>
    {names.split(" ").map((name) => {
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
);
