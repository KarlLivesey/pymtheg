// SPDX-License-Identifier: MIT
// Studio does not answer, or was started again: said on the page where nothing
// of it was read yet. What was read stays, with the line at the lower edge.
import { createContext, useContext, type ReactNode } from "react";
import { Button } from "./ui/Button";
import { Empty } from "./ui/Empty";

/** How it is away: silent, and asked again, or started again, when nothing in
 * this tab can reach it. */
export type Away =
  | { is: "silent"; askAgain: () => void }
  | { is: "started again" };

/** Null while it answers. */
export const StudioAway = createContext<Away | null>(null);

/** In the place of what is still to be read: `children` say that it is being
 * read, or why it was not, unless Studio is away. */
export function WhileUnread({ children = null }: { children?: ReactNode }) {
  const away = useContext(StudioAway);
  if (!away) return children;
  if (away.is === "started again")
    return (
      <Empty title="Studio was started again">
        <p>
          Copy what you have not sent from this tab, then open the address that
          Studio printed.
        </p>
      </Empty>
    );
  return (
    <Empty title="Studio does not answer">
      <p>
        Anything you wrote is still in this tab, which goes on by itself once
        Studio answers. If you ended Studio, copy what you need from here and
        open its new address.
      </p>
      <Button look="primary" onClick={away.askAgain}>
        Try again
      </Button>
    </Empty>
  );
}
