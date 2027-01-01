// SPDX-License-Identifier: MIT
import { useRef } from "react";
// How the design stands, above whichever view of a run is open: what was
// found, what is not proven, and from which text that is. Each number leads
// to what it counts.
import {
  standingWords,
  type Sentence,
  type Standing,
} from "../../src/reporting/standing";
import type { StudioRun } from "../../src/studio/protocol";
import { changedWords, type RunContext } from "./run-context";
import { focusPage } from "./free-focus";
import { capital, few } from "../../src/shared/project-sentence";
import { Button } from "./ui/Button";
import { RunNow } from "./RunNow";
import { Sentences } from "./Sentences";
import type { useRunCancellation } from "./WorkspaceToolbar";
import "./results-head.css";

export function ResultsHead({
  file,
  stands,
  told,
  run,
  active,
  going,
  cancellation,
  context,
  isBefore,
  isUnstarted,
  isStopped,
  isStarting,
  byOthers,
  users,
  onNewer,
  isOlder,
  onFaults,
  onOthers,
  onLooks,
  onUnproven,
  onProven,
  verify,
  onCheck,
}: {
  /** The view that is open. */
  /** The file that is open: a run of another one says which. */
  file: string;
  /** Null before the first check. */
  stands: Standing | null;
  /** What the first of it says. */
  told: Parameters<typeof standingWords>[2];
  run: StudioRun | null;
  /** One of this file that is under way. */
  active: StudioRun | undefined;
  /** The one that is under way, also of another file. */
  going: StudioRun | undefined;
  cancellation: ReturnType<typeof useRunCancellation>;
  context: RunContext;
  /** It is of the run before, while the chosen one goes on. */
  isBefore: boolean;
  /** The check asked for last could not start: this is the one before it. */
  isUnstarted: boolean;
  /** The last check of this file was stopped and told nothing: this is the one
   * before it. */
  isStopped: boolean;
  /** One was asked for that is not under way yet. */
  isStarting: boolean;
  /** What the check of another file found here: said in the place of how that
   * other file stands. */
  byOthers: { words: string; onShow: () => void } | undefined;
  /** What was found in the files that use this one: it changes nothing of how
   * this one stands. */
  users: { found: number; onShow: () => void };
  /** To the result that came while this one was read. */
  onNewer: (() => void) | undefined;
  /** That, or not of the text as it is now. */
  isOlder: boolean;
  onFaults: () => void;
  /** To the first fault in another file. */
  onOthers: () => void;
  onLooks: () => void;
  onUnproven: () => void;
  onProven: () => void;
  /** Tries the chosen machine, if it is left to try. */
  verify: { name: string; onVerify: () => void } | undefined;
  onCheck: () => void;
}) {
  const sentence = useRef<HTMLDivElement>(null);
  const hasFailed = run?.status === "failed",
    isEdited = !active && !isBefore && !!context?.isEdited,
    // An edit since then says of itself from when it is.
    inShort = !!active || isBefore || (isUnstarted && !isEdited);
  const words =
    stands &&
    standingWords(
      stands,
      inShort ? "in-short" : isEdited ? "before-edit" : "now",
      told,
    );
  const goals = {
    fault: onFaults,
    others: onOthers,
    look: onLooks,
    unproven: onUnproven,
    proven: onProven,
  };
  const spoken = (sentences: readonly Sentence[]) => (
    <Sentences of={sentences} goals={goals} />
  );
  // Beside something to put right it waits with what was checked.
  const open = stands?.faults ? [] : (words?.open ?? []);
  const again =
    isUnstarted ||
    ((context?.warning || stands?.by === "stopped") && !active && !isBefore);
  // Beside something to put right it is only noise how it was looked for.
  const scope =
    stands?.faults || stands?.by === "stopped" ? "" : context?.scope;
  const around =
    !active && !isBefore && !isUnstarted && context && !hasFailed
      ? byOthers
        ? // Of this file its own sentence says it.
          changedWords(context.changed.filter((path) => path !== file))
        : [context.file !== file && context.file, context.detail || scope]
            .filter(Boolean)
            .join(" · ")
      : "";
  const found = byOthers && (
    <span className="found">
      <button type="button" className="text-link" onClick={byOthers.onShow}>
        {byOthers.words}
      </button>
      .
    </span>
  );
  return (
    <div
      ref={sentence}
      tabIndex={-1}
      className={`results-head ${isOlder ? "older" : ""}`}
    >
      <p>
        {going && (
          <RunNow
            run={going}
            file={file}
            cancellation={cancellation}
            sentence={sentence}
          />
        )}
        {isUnstarted && (
          <strong className="faults">The check could not start. </strong>
        )}
        {isStopped && <span role="status">The check was stopped. </span>}
        {hasFailed ? (
          <strong className="faults">The check did not finish</strong>
        ) : words && found && !active && !isBefore ? (
          found
        ) : words ? (
          <span className={inShort ? "found before-run" : "found"}>
            {inShort &&
              (isUnstarted || isStopped
                ? "Before that: "
                : !active && run
                  ? `${run.request.file} · before this run: `
                  : "Before this run: ")}
            {spoken(words.found)}
          </span>
        ) : (
          !active &&
          (isStarting ? (
            <span role="status">Starting the check…</span>
          ) : (
            (found ??
            (isStopped
              ? "This file has no result yet."
              : "No result of this file is here."))
          ))
        )}
        {words && !inShort && !found && users.found > 0 && (
          <span className="of-users">
            <button type="button" className="text-link" onClick={users.onShow}>
              {capital(few(users.found, "thing was", "things were"))} found in
              files that use this one
            </button>
            .
          </span>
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
      </p>
      {open.length > 0 && (
        <p className="not-proven">
          <span>{spoken(open)}</span>
          {verify && !isOlder && (
            <Button
              bar
              aria-label={`Go through every state of ${verify.name}`}
              onClick={verify.onVerify}
            >
              Go through every state
            </Button>
          )}
        </p>
      )}
    </div>
  );
}
