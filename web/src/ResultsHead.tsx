// SPDX-License-Identifier: MIT
// How the design stands, above whichever view of a run is open: what was
// found, what is not proven, and from which text that is. Each number leads
// to what it counts.
import type { ReactNode } from "react";
import { standingWords, type Standing } from "../../src/reporting/standing";
import type { StudioRun } from "../../src/studio/protocol";
import { runProgress } from "./app-helpers";
import type { RunContext } from "./run-context";
import { Button } from "./ui/Button";
import "./results-head.css";

export function ResultsHead({
  title,
  file,
  stands,
  run,
  active,
  context,
  isKept,
  onNewer,
  onFaults,
  onLooks,
  onUnproven,
  onProven,
  verify,
  onCheck,
}: {
  /** The view that is open. */
  title: string;
  /** The file that is open: a run of another one says which. */
  file: string;
  /** Null before the first check. */
  stands: Standing | null;
  run: StudioRun | null;
  /** One of this file that is under way. */
  active: StudioRun | undefined;
  context: RunContext;
  /** It is of the run before: the one asked for has no result yet. */
  isKept: boolean;
  /** To the result that came while this one was read. */
  onNewer: (() => void) | undefined;
  onFaults: () => void;
  onLooks: () => void;
  onUnproven: () => void;
  onProven: () => void;
  /** Tries the chosen machine, if it is left to try. */
  verify: { name: string; onVerify: () => void } | undefined;
  onCheck: () => void;
}) {
  const words = stands && standingWords(stands);
  // While a run goes on, what is said is of the one before.
  const isOlder = isKept || !!active || !!context?.warning;
  const hasFailed = run?.status === "failed";
  const link = (text: string, onClick: () => void, look = "") => (
    <button type="button" className={`text-link ${look}`} onClick={onClick}>
      {text}
    </button>
  );
  const found = words && [
    ...(words.faults ? [link(words.faults, onFaults, "faults")] : []),
    ...(words.rest ? [<strong key="rest">{words.rest}</strong>] : []),
    ...(words.looks ? [link(words.looks, onLooks)] : []),
    ...(words.proven ? [link(words.proven, onProven)] : []),
  ];
  const open = words && [
    ...(words.unproven ? [link(words.unproven, onUnproven)] : []),
    ...(words.untried && !active && !isKept ? [words.untried] : []),
  ];
  const again = context?.warning && !active && !isKept;
  return (
    <div className={`results-head ${isOlder ? "older" : ""}`}>
      <h2 className="sr-only">{title}</h2>
      <p>
        {active && (
          <span role="status" className="run-now">
            {runProgress(active)}
          </span>
        )}
        {hasFailed ? (
          <strong className="faults">The check did not finish</strong>
        ) : found ? (
          <Dotted parts={found} />
        ) : (
          !active && "Not checked yet"
        )}
        {active || isKept
          ? found && (
              <span>
                {!active && run ? `${run.request.file} · ` : ""}Before this run.
              </span>
            )
          : context &&
            !hasFailed && (
              <span className="run-scope">
                {[
                  context.file !== file && context.file,
                  context.detail || context.scope,
                ]
                  .filter(Boolean)
                  .join(" · ")}
              </span>
            )}
        {onNewer ? (
          <Button bar onClick={onNewer}>
            Show the newer result
          </Button>
        ) : (
          (again || hasFailed) && (
            <Button bar onClick={onCheck}>
              {hasFailed ? "Try again" : "Check again"}
            </Button>
          )
        )}
      </p>
      {!!open?.length && (
        <p className="not-proven">
          <Dotted parts={open} />
          {verify && !isOlder && (
            <Button
              bar
              aria-label={`Verify ${verify.name}`}
              onClick={verify.onVerify}
            >
              Verify
            </Button>
          )}
        </p>
      )}
    </div>
  );
}

const Dotted = ({ parts }: { parts: readonly ReactNode[] }) => (
  <span>
    {parts.map((part, i) => (
      <span key={i}>
        {i > 0 && " · "}
        {part}
      </span>
    ))}
  </span>
);
