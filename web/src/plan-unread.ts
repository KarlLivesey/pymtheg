// SPDX-License-Identifier: MIT
// That the plan could not be read, why, and what asks again for the very same:
// known in one place. A part of the page that has a place for it says so by
// `useUnreadHere`; where none does, the page's top tells it. So it is told
// once, and where one is looking.
import { createContext, useContext, useLayoutEffect } from "react";

export interface Unread {
  why: string;
  /** Another version was asked for than the one that is shown. */
  isOther: boolean;
  /** Reads again what was asked for then. */
  again: () => void;
}
export const PlanUnread = createContext<{
  unread: Unread | null;
  /** One more part tells it, or one less. */
  onTell: (change: 1 | -1) => void;
}>({ unread: null, onTell: () => {} });

/** What could not be read, for a part that tells it while `isTold`. */
export function useUnreadHere(isTold: boolean): Unread | null {
  const { unread, onTell } = useContext(PlanUnread),
    tells = isTold && !!unread;
  useLayoutEffect(() => {
    if (!tells) return;
    onTell(1);
    return () => onTell(-1);
  }, [tells, onTell]);
  return isTold ? unread : null;
}
