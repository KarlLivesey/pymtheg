// SPDX-License-Identifier: MIT
// Studio does not answer: said on the page where nothing of it was read yet.
// What was read stays, with the line at the lower edge.
import { createContext, useContext, type ReactNode } from "react";
import { Button } from "./ui/Button";
import { Empty } from "./ui/Empty";

/** Asks Studio again; null while it answers. */
export const StudioAway = createContext<(() => void) | null>(null);

/** In the place of what is still to be read: `children` say that it is being
 * read, unless nobody answers. */
export function WhileUnread({ children = null }: { children?: ReactNode }) {
  const askAgain = useContext(StudioAway);
  if (!askAgain) return children;
  return (
    <Empty title="Studio does not answer">
      <p>
        Anything you wrote is still in this tab, which goes on by itself once
        Studio answers. If you ended Studio, copy what you need from here and
        open its new address.
      </p>
      <Button look="primary" onClick={askAgain}>
        Try again
      </Button>
    </Empty>
  );
}
