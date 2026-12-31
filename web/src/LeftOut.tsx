// SPDX-License-Identifier: MIT
// Git's ignore rules can keep what is written here from everybody else.
import { createContext, useContext, useState } from "react";
import { Button } from "./ui/Button";
import "./left-out.css";

/** What they leave out, and of which project; undefined where all goes along
 * with it. */
export const LeftOut = createContext<
  { path: string; root: string } | undefined
>(undefined);

/** In full, with what one can do. */
export function LeftOutHere() {
  const leftOut = useContext(LeftOut);
  return leftOut ? (
    <span className="left-out">
      <strong>
        Git leaves out <code>{leftOut.path}</code> here
      </strong>
      <span>
        What is in it stays on this machine. Remove that from Git’s ignore
        rules, and it goes along with the project.
      </span>
    </span>
  ) : null;
}

const meantKey = (root: string) => `pymtheg-left-out-meant:${root}`;
/** Whether it is still to be said on Home: some keep a plan to themselves,
 * and say so once in this browser. Another path is another matter. */
export function useLeftOutUnsaid() {
  const leftOut = useContext(LeftOut),
    [meant, setMeant] = useState<string>();
  if (!leftOut) return null;
  const { path, root } = leftOut;
  let kept = meant;
  try {
    kept ??= localStorage.getItem(meantKey(root)) ?? undefined;
  } catch {
    // Storage refused: it holds until the page is left.
  }
  if (kept === path) return null;
  return () => {
    setMeant(path);
    try {
      localStorage.setItem(meantKey(root), path);
    } catch {
      // As above.
    }
  };
}
export const LeftOutOnHome = ({ onMeant }: { onMeant: () => void }) => (
  <div className="home-left-out">
    <LeftOutHere />
    <Button onClick={onMeant}>Keep it this way</Button>
  </div>
);
