// SPDX-License-Identifier: MIT
// How the design stands, above whichever view of a run is open: what was
// found, what is not proven, and from which text that is. Each number leads
// to what it counts.
import {
  endOf,
  standingWords,
  type Sentence,
  type Standing,
} from "../../src/reporting/standing";
import type { StudioRun } from "../../src/studio/protocol";
import { runProgress } from "./app-helpers";
import type { RunContext } from "./run-context";
import { focusPage } from "./free-focus";
import { Button } from "./ui/Button";
import "./results-head.css";

export function ResultsHead({
  title,
  file,
  stands,
  told,
  run,
  active,
  context,
  isBefore,
  isUnstarted,
  isUnchecked,
  onNewer,
  isOlder,
  onFaults,
  onLooks,
  onUnproven,
  onProven,
  verify,
  onTry,
  onCheck,
}: {
  /** The view that is open. */
  title: string;
  /** The file that is open: a run of another one says which. */
  file: string;
  /** Null before the first check. */
  stands: Standing | null;
  /** What the first of it says. */
  told: Parameters<typeof standingWords>[2];
  run: StudioRun | null;
  /** One of this file that is under way. */
  active: StudioRun | undefined;
  context: RunContext;
  /** It is of the run before, while the chosen one goes on. */
  isBefore: boolean;
  /** The check asked for last could not start: this is the one before it. */
  isUnstarted: boolean;
  /** Of this file there is no result: what is shown is of another. */
  isUnchecked: boolean;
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
  /** Asks for inputs to try the chosen flow with, where no bar offers it. */
  onTry: (() => void) | undefined;
  onCheck: () => void;
}) {
  const hasFailed = run?.status === "failed",
    isEdited = !active && !isBefore && !!context?.isEdited,
    // An edit since then says of itself from when it is.
    inShort = !!active || isBefore || (isUnstarted && !isEdited);
  /** Nobody is told of this file what was found in another. */
  const isOfOther = isUnstarted && isUnchecked;
  const words =
    stands && !isOfOther
      ? standingWords(
          stands,
          inShort ? "in-short" : isEdited ? "before-edit" : "now",
          told,
        )
      : null;
  const goals = {
    fault: onFaults,
    look: onLooks,
    unproven: onUnproven,
    proven: onProven,
  };
  const spoken = (sentences: readonly Sentence[]) =>
    sentences.map((pieces, i) => (
      <span key={i}>
        {i > 0 && " "}
        {pieces.map(({ text, to, look = "" }, k) =>
          to ? (
            // A button is a box of its own: a sentence could not go on beside
            // the end of a long one.
            <span
              key={k}
              role="button"
              tabIndex={0}
              className={`text-link ${look}`}
              onClick={goals[to]}
              onKeyDown={(event) => {
                if (event.key !== "Enter" && event.key !== " ") return;
                event.preventDefault();
                goals[to]();
              }}
            >
              {text}
            </span>
          ) : look ? (
            <strong key={k} className={look}>
              {text}
            </strong>
          ) : (
            text
          ),
        )}
        {endOf(pieces)}
      </span>
    ));
  const open = words?.open ?? [];
  const again =
    isUnstarted ||
    ((context?.warning || stands?.by === "stopped") && !active && !isBefore);
  // Beside something to put right it is only noise how it was looked for.
  const scope =
    stands?.faults || stands?.by === "stopped" ? "" : context?.scope;
  const around = isOfOther
    ? context?.file && `What stands below is of ${context.file}.`
    : !active && !isBefore && !isUnstarted && context && !hasFailed
      ? [context.file !== file && context.file, context.detail || scope]
          .filter(Boolean)
          .join(" · ")
      : "";
  return (
    <div className={`results-head ${isOlder ? "older" : ""}`}>
      <h2 className="sr-only">{title}</h2>
      <p>
        {active && (
          <span role="status" className="run-now">
            {runProgress(active)}
          </span>
        )}
        {isUnstarted && (
          <strong className="faults">The check could not start. </strong>
        )}
        {hasFailed && !isOfOther ? (
          <strong className="faults">The check did not finish</strong>
        ) : words ? (
          <span className={inShort ? "found before-run" : "found"}>
            {inShort &&
              (isUnstarted
                ? "Before that: "
                : !active && run
                  ? `${run.request.file} · before this run: `
                  : "Before this run: ")}
            {spoken(words.found)}
          </span>
        ) : (
          !active &&
          (isOfOther
            ? "This file is not checked yet."
            : !isUnstarted && "Not checked yet")
        )}
        {around && <span className="run-scope">{around}</span>}
        {onNewer ? (
          <Button bar onClick={onNewer}>
            Show the newer result
          </Button>
        ) : (
          (again || hasFailed) && (
            <Button
              bar
              onClick={({ currentTarget }) => {
                focusPage(currentTarget);
                onCheck();
              }}
            >
              {hasFailed || isUnstarted ? "Try again" : "Check again"}
            </Button>
          )
        )}
        {onTry && (
          <Button bar onClick={onTry}>
            Try inputs
          </Button>
        )}
      </p>
      {open.length > 0 && (
        <p className="not-proven">
          <span>{spoken(open)}</span>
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
