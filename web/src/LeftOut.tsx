// SPDX-License-Identifier: MIT
// Git's ignore rules can keep what is written here from everybody else.
import { createContext, useContext, useState } from "react";
import type { LeftOut as OfGit } from "../../src/shared/left-out";
import { Button } from "./ui/Button";
import "./left-out.css";

/** What they leave out, and of which project; undefined where all goes along
 * with it. */
export const LeftOut = createContext<(OfGit & { root: string }) | undefined>(
  undefined,
);

/** The parts they name; of many the first. */
export const PartsLeftOut = ({ parts }: { parts: readonly string[] }) => (
  <>
    {parts.slice(0, 2).map((part, index) => (
      <span key={part}>
        {index > 0 && ", "}
        <code>{part}</code>
      </span>
    ))}
    {parts.length > 2 && ` and ${parts.length - 2} more`}
  </>
);

/** In full, with what one can do. */
export function LeftOutHere() {
  const leftOut = useContext(LeftOut);
  if (!leftOut) return null;
  return (
    <span className="left-out">
      {leftOut.all === undefined ? (
        <>
          <strong>Git leaves out a part of what is written here</strong>
          <span>
            It is <PartsLeftOut parts={leftOut.parts} />. Others who have the
            project do not get all of it. Remove that from Git’s ignore rules,
            and they do.
          </span>
        </>
      ) : (
        <>
          <strong>
            Git leaves out <code>{leftOut.all}</code> here
          </strong>
          <span>
            What is in it stays on this machine. Remove that from Git’s ignore
            rules, and it goes along with the project.
          </span>
        </>
      )}
    </span>
  );
}

const meantKey = (root: string) => `pymtheg-left-out-meant:${root}`;
/** Said on Home until somebody says that it is to be so: once in this
 * browser. Another path is another matter. */
function useUnsaid() {
  const leftOut = useContext(LeftOut),
    [meant, setMeant] = useState<string>();
  if (!leftOut) return null;
  const { root } = leftOut,
    what = leftOut.all ?? leftOut.parts.join("\n");
  let kept = meant;
  try {
    kept ??= localStorage.getItem(meantKey(root)) ?? undefined;
  } catch {
    // Storage refused: it holds until the page is left.
  }
  if (kept === what) return null;
  return () => {
    setMeant(what);
    try {
      localStorage.setItem(meantKey(root), what);
    } catch {
      // As above.
    }
  };
}
export function LeftOutOnHome() {
  const onMeant = useUnsaid();
  return (
    onMeant && (
      <section className="home-left-out" aria-label="What Git leaves out">
        <LeftOutHere />
        <Button
          onClick={() => {
            // The button goes from under the focus.
            document.querySelector("main")?.focus({ preventScroll: true });
            onMeant();
          }}
        >
          Keep it this way
        </Button>
      </section>
    )
  );
}
