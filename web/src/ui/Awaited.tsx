// SPDX-License-Identifier: MIT
// In the place of what a page reads, while nothing of it was read yet: nothing
// for a moment, as most is there by then; then one sentence that names it, and
// the pale shape of its lines; and where it failed, why, with the way to try
// again. What was read before stays instead, and says that it is from before.
import { useEffect, useState } from "react";
import { capital } from "../../../src/shared/project-sentence";
import { WhileUnread } from "../StudioAway";
import { ReadStatus } from "../ReadStatus";
import { Button } from "./Button";
import "./awaited.css";

/** Until then nothing is said, and from then on that it takes long. */
const moment = 300,
  long = 10_000;
/** The wait that ended last. Where another part of the page waits for the same
 * at once, it goes on with it: for who waits it is one. */
let last = { what: "", began: 0, ended: -Infinity };
function beganAt(what: string) {
  const now = performance.now();
  return last.what === what && now - last.ended < 100 ? last.began : now;
}

interface What {
  /** "the plan": it is read, or could not be. */
  what: string;
  /** How many lines of it are hinted at. */
  rows?: number;
}

export function Awaited({
  error,
  onRetry,
  ...what
}: What & { error: string; onRetry: () => void }) {
  // Who asks again sees at once that it is being read.
  const [hasFailed, setHasFailed] = useState(false);
  if (error && !hasFailed) setHasFailed(true);
  return (
    <WhileUnread>
      <div className="awaited">
        {error ? (
          <p role="alert">
            <span>
              {capital(what.what)} could not be read: {error}
            </span>
            <Button
              bar
              onClick={({ currentTarget }) => {
                // The button goes; the focus stays with the page.
                currentTarget.closest("main")?.focus({ preventScroll: true });
                onRetry();
              }}
            >
              Try again
            </Button>
          </p>
        ) : (
          // For another thing it is another wait.
          <Waits key={what.what} {...what} isAtOnce={hasFailed} />
        )}
      </div>
    </WhileUnread>
  );
}

/** Above what was read before, where it could not be read again. */
export const FromBefore = ({
  what,
  isOther = false,
  error,
  onRetry,
}: {
  what: string;
  /** Another version of it was asked for than the one below. */
  isOther?: boolean;
  error: string;
  onRetry: () => void;
}) => (
  <ReadStatus
    label={
      isOther
        ? `That version of ${what} could not be read. This is the one from before.`
        : `${capital(what)} could not be read again, and this is from before.`
    }
    failure={{
      reason: error,
      retry: onRetry,
      retryLabel: `Try again to read ${what}`,
      retryWord: "Try again",
    }}
  />
);

function Waits({
  what,
  rows = 0,
  isAtOnce = false,
}: What & { isAtOnce?: boolean }) {
  const [began] = useState(() => beganAt(what)),
    [waited, setWaited] = useState(() =>
      Math.max(performance.now() - began, isAtOnce ? moment : 0),
    );
  useEffect(() => {
    const gone = performance.now() - began,
      timers = [moment, long]
        .filter((after) => after > gone)
        .map((after) =>
          setTimeout(
            () => setWaited((old) => Math.max(old, after)),
            after - gone,
          ),
        );
    return () => {
      timers.forEach(clearTimeout);
      last = { what, began, ended: performance.now() };
    };
  }, [what, began]);
  const isSaid = waited >= moment,
    isLong = waited >= long;
  return (
    <>
      {/* It is told once: that it takes long is there to be read. */}
      <p role="status" className={isLong ? "sr-only" : undefined}>
        {isSaid && `Reading ${what}…`}
      </p>
      {isLong && <p>Still reading {what}, for more than ten seconds.</p>}
      {isSaid && rows > 0 && (
        <div className="awaited-rows" aria-hidden="true">
          {Array.from({ length: rows }, (_, i) => (
            <span key={i} />
          ))}
        </div>
      )}
    </>
  );
}
