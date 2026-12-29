// SPDX-License-Identifier: MIT
// How the design stands, above whichever view of a run is open: what was
// found, what is not proven, and from which text that is. Each number leads
// to what it counts.
import type { ReactNode } from "react";
import { standingWords, type Standing } from "../../src/reporting/standing";
import { capital } from "../../src/shared/project-sentence";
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
  isBefore,
  onNewer,
  isOlder,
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
  /** It is of the run before, while the chosen one goes on. */
  isBefore: boolean;
  /** To the result that came while this one was read. */
  onNewer: (() => void) | undefined;
  /** That, or not of the text as it is now. */
  isOlder: boolean;
  onFaults: () => void;
  onLooks: () => void;
  onUnproven: () => void;
  onProven: () => void;
  /** Tries the chosen machine, if it is left to try. */
  verify: { name: string; onVerify: () => void } | undefined;
  onCheck: () => void;
}) {
  const words = stands && standingWords(stands);
  const hasFailed = run?.status === "failed";
  const link = (text: string, onClick: () => void, look = "") => (
    <button type="button" className={`text-link ${look}`} onClick={onClick}>
      {text}
    </button>
  );
  /** As a sentence begins, but after "Before this run:". */
  const first = (text: string) => (active || isBefore ? text : capital(text));
  const found = words && [
    ...(words.faults ? [link(first(words.faults), onFaults, "faults")] : []),
    ...(words.rest
      ? [
          <strong key="rest">
            {active || isBefore
              ? words.rest[0]!.toLowerCase() + words.rest.slice(1)
              : words.rest}
          </strong>,
        ]
      : []),
    ...(words.looks
      ? [
          <>
            {link(capital(words.looks), onLooks)}
            {words.notTried &&
              `${stands.looks > 1 ? ", " : ": "}${words.notTried}`}
          </>,
        ]
      : []),
    ...(words.proven ? [link(words.proven, onProven)] : []),
  ];
  const open = words && [
    ...(words.unproven ? [link(words.unproven, onUnproven)] : []),
    ...(words.untried && !active && !isBefore ? [words.untried] : []),
  ];
  const again = context?.warning && !active && !isBefore;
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
          <span className={active || isBefore ? "found before-run" : "found"}>
            {(active || isBefore) &&
              (!active && run
                ? `${run.request.file} · before this run: `
                : "Before this run: ")}
            <Dotted parts={found} between=". " />.
          </span>
        ) : (
          !active && "Not checked yet"
        )}
        {!active && !isBefore && context && !hasFailed && (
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

const Dotted = ({
  parts,
  between = " · ",
}: {
  parts: readonly ReactNode[];
  between?: string;
}) => (
  <span>
    {parts.map((part, i) => (
      <span key={i}>
        {i > 0 && between}
        {part}
      </span>
    ))}
  </span>
);
