// SPDX-License-Identifier: MIT
// Why nothing of Studio can be read now: said on the page where nothing was
// read yet. What was read stays, with the line at the lower edge.
import { createContext, useContext, type ReactNode } from "react";
import { focusPage } from "./free-focus";
import { Button } from "./ui/Button";
import { Empty } from "./ui/Empty";

/** How it is away. */
export type Away =
  | { is: "silent"; askAgain: () => void }
  /** It answers, and says why it could not open the project. */
  | {
      is: "refusing";
      why: string;
      /** Nothing of the project was read before. */
      isShut: boolean;
      askAgain: () => void;
    }
  /** Nothing in this tab can reach it: `enter` starts the page anew, once its
   * new address was opened here. */
  | { is: "started again"; enter: (() => void) | null };

/** Null while it answers. */
export const StudioAway = createContext<Away | null>(null);

/** In the place of what is still to be read: `children` say that it is being
 * read, or why it was not, unless Studio is away. */
export function WhileUnread({ children = null }: { children?: ReactNode }) {
  const away = useContext(StudioAway);
  switch (away?.is) {
    case undefined:
      return children;
    case "started again":
      return (
        <Empty title="Studio was started again">
          {away.enter ? (
            <>
              <p>
                This tab still holds what was not saved in it. Open the new
                address in another tab, or start here again without it.
              </p>
              <Button look="primary" onClick={away.enter}>
                Start here again
              </Button>
            </>
          ) : (
            <p>
              Copy what you have not sent from this tab, then open the address
              that Studio printed.
            </p>
          )}
        </Empty>
      );
    case "refusing":
      return (
        <Empty title="Studio could not open the project">
          <p>{away.why}</p>
          <p>Nothing in it was changed. Put it right, then try again.</p>
          <AskAgain onAsk={away.askAgain} />
        </Empty>
      );
    case "silent":
      return (
        <Empty title="Studio does not answer">
          <p>
            Anything you wrote is still in this tab, which goes on by itself
            once Studio answers. If you ended Studio, copy what you need from
            here and open its new address.
          </p>
          <AskAgain onAsk={away.askAgain} />
        </Empty>
      );
  }
}

const AskAgain = ({ onAsk }: { onAsk: () => void }) => (
  <Button
    look="primary"
    onClick={({ currentTarget }) => {
      focusPage(currentTarget);
      onAsk();
    }}
  >
    Try again
  </Button>
);
