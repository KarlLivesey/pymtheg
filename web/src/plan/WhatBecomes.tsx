// SPDX-License-Identifier: MIT
// Who finishes a version says what becomes of the records that are not done.
import {
  howFar,
  type ProgressCounts,
} from "../../../src/shared/version-progress";
import "./what-becomes.css";

export interface Rest {
  rest: "carry" | "drop";
  /** Why they are dropped, where that is said. */
  reason: string;
}
export const goOn: Rest = { rest: "carry", reason: "" };

/** How many of its records are done, and how many are not. */
export function doneAndLeft(progress: ProgressCounts) {
  const left = progress.planned + progress.unverified;
  return { done: howFar(progress).total - left, left };
}

/** The next version's name, where the names so far count on by one ("0.3"
 * after "0.2" is followed by "0.4"); else none. A year's months and a number
 * that grows a digit can go on in more than one way. */
export function nameAfter(id: string, names: readonly string[]) {
  const [, before = "", last = ""] = /^(.*?)(\d{1,9})$/.exec(id) ?? [];
  if (!last || /\d{4}\D$/.test(before)) return "";
  const at = (by: number) =>
    before + String(Number(last) + by).padStart(last.length, "0");
  const next = at(1);
  return next.length === id.length &&
    names.includes(at(-1)) &&
    !names.includes(next)
    ? next
    : "";
}

/** What was done, once it is: `next` is the version that began. */
export function finishedWords(
  id: string,
  next: ProgressCounts,
  dropped: number,
) {
  const went = howFar(next).total,
    records = (n: number) =>
      `${n.toLocaleString("en")} ${n === 1 ? "record" : "records"}`;
  return [
    `${id} is finished.`,
    ...(went ? [`${records(went)} went on.`] : []),
    ...(dropped
      ? [`${records(dropped)} ${dropped === 1 ? "was" : "were"} dropped.`]
      : []),
  ].join(" ");
}

export function WhatBecomes({
  progress,
  waiting,
  isBuiltKnown,
  value: { rest, reason },
  onChange,
}: {
  progress: ProgressCounts;
  /** Questions among them that wait for whoever is here. */
  waiting: number;
  isBuiltKnown: boolean;
  value: Rest;
  onChange: (value: Rest) => void;
}) {
  const { done, left } = doneAndLeft(progress),
    records = (n: number) =>
      `${n.toLocaleString("en")} ${n === 1 ? "record is" : "records are"}`;
  if (!left)
    return (
      <p>{done ? "All its records are done." : "No record is left in it."}</p>
    );
  const others =
    left === 1 ? "the other" : `the ${left.toLocaleString("en")} others`;
  return (
    <fieldset className="what-becomes">
      <legend>
        {!isBuiltKnown
          ? "What becomes of the records that are not done?"
          : done
            ? `${records(done)} done. What becomes of ${others}?`
            : `None of its records is done. What becomes of ${left === 1 ? "it" : "them"}?`}
      </legend>
      {isBuiltKnown && progress.unverified > 0 && (
        <p className="muted">
          {progress.unverified === left
            ? left === 1
              ? "It has code"
              : "They have code"
            : `${progress.unverified.toLocaleString("en")} of them ${progress.unverified === 1 ? "has" : "have"} code`}{" "}
          that could not be checked.
        </p>
      )}
      <label>
        <input
          type="radio"
          name="what-becomes"
          checked={rest === "carry"}
          onChange={() => onChange({ rest: "carry", reason })}
        />
        <strong>
          {left === 1 ? "It goes" : "They go"} on in the next version
        </strong>
        {waiting > 0 && waiting < left && (
          <span>
            {waiting === 1
              ? "Also the question that waits for you."
              : `Also the ${waiting.toLocaleString("en")} questions that wait for you.`}
          </span>
        )}
      </label>
      <label>
        <input
          type="radio"
          name="what-becomes"
          checked={rest === "drop"}
          onChange={() => onChange({ rest: "drop", reason })}
        />
        <strong>{left === 1 ? "It is" : "They are"} dropped</strong>
        <span>
          {left === 1 ? "It stays" : "They stay"} in the plan, but in no
          version.
        </span>
      </label>
      {rest === "drop" && (
        <label className="what-becomes-why">
          Why{" "}
          <input
            value={reason}
            placeholder="may stay empty"
            maxLength={4000}
            onChange={(event) => onChange({ rest, reason: event.target.value })}
          />
        </label>
      )}
    </fieldset>
  );
}
