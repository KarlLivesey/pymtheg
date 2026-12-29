// SPDX-License-Identifier: MIT
// The steps to a broken rule: a table, a column for each thing that changes
// on the way or that the rule speaks of; where there is no room for one, the
// same in lines.
import type { ReactNode } from "react";
import type { Way, WayStep } from "../../src/reporting/trace-way";
import { displayValue } from "./display";

/** A value as one says it. */
export const wayValue = (value: unknown) =>
  value === true ? "yes" : value === false ? "no" : displayValue(value);

// In letters: what is longer reads better in a line than in a column.
const widestValue = 24,
  widestStep = 28,
  /** Less room than this has no table. */
  narrow = 60,
  /** So many names stand at the start, where there are lines. */
  mostAtStart = 6;

/** The names that have a column in a room of so many letters: as many as fit
 * with their names whole. Null where there is no room for a table. */
export function columnsOf(
  { names, steps, labelOf }: Way,
  shown: readonly WayStep[],
  stepName: (step: WayStep) => string,
  room: number,
): string[] | null {
  if (room < narrow) return null;
  let left =
    room -
    Math.min(
      widestStep,
      Math.max(...shown.map((step) => stepName(step).length)),
    ) -
    6;
  const columns = names.filter((name) => {
    const widest = Math.max(
      ...shown.map(({ values }) =>
        Object.hasOwn(values, name) ? wayValue(values[name]).length : 0,
      ),
    );
    const need = Math.max(labelOf(name).length, widest) + 3;
    if (widest > widestValue || need > left) return false;
    left -= need;
    return true;
  });
  return columns.length || !names.length || !steps.length ? columns : null;
}

/** What a step has to tell of a name: that it is another now, or what a call
 * gave back, also where that is the same again. */
const tells = (step: WayStep, name: string) =>
  step.changed.has(name) || step.gives === name;

export function TraceSteps({
  way,
  shown,
  columns,
  chosen,
  stepName,
  lineOf,
  onStep,
  before,
  more,
}: {
  way: Way;
  shown: readonly WayStep[];
  columns: readonly string[] | null;
  /** The one that was gone to in the text. */
  chosen: number;
  stepName: (step: WayStep) => string;
  /** Of a statement, which is the same in more than one place. */
  lineOf: (step: WayStep) => number | undefined;
  /** Undefined where its place in the text is not known. */
  onStep: (step: WayStep) => (() => void) | undefined;
  /** What stands before this step to show those that are left out. */
  before: number;
  more: ReactNode;
}) {
  const end = way.steps.length - 1,
    { loopsTo } = way;
  const isEnd = ({ index }: WayStep) => index === end && loopsTo === undefined;
  const look = (step: WayStep) =>
    [
      isEnd(step) && "is-end",
      step.index > 0 && step.index === chosen && "is-chosen",
      loopsTo !== undefined && step.index > loopsTo && "is-round",
    ]
      .filter(Boolean)
      .join(" ");
  /** What the rule speaks of is marked where it breaks. */
  const value = (step: WayStep, name: string) => {
    const words = wayValue(step.values[name]);
    const isBroken = isEnd(step) && way.speaksOf.has(name);
    return isBroken || tells(step, name) ? (
      <b className={isBroken ? "broken" : ""}>{words}</b>
    ) : (
      words
    );
  };
  const head = (step: WayStep) => {
    const go = onStep(step),
      line = lineOf(step);
    return (
      <>
        <small>{step.index || ""}</small>
        {go ? (
          <button type="button" className="way-step" onClick={go}>
            {stepName(step)}
          </button>
        ) : (
          <span className="way-step">{stepName(step)}</span>
        )}
        {line !== undefined && <small className="way-line">line {line}</small>}
      </>
    );
  };
  const said = (step: WayStep, name: string, before: WayStep | undefined) => {
    if (!Object.hasOwn(step.values, name))
      return (
        <>
          {way.labelOf(name)} is <b>gone</b>
        </>
      );
    const verb =
      !before || !Object.hasOwn(before.values, name) || step.gives === name
        ? "is"
        : step.changed.has(name)
          ? "becomes"
          : "stays";
    return (
      <>
        {way.labelOf(name)} {verb} {value(step, name)}
      </>
    );
  };
  /** Of a step, what `names` say, each in a few words. */
  const words = (step: WayStep, names: readonly string[]) =>
    names.length > 0 && (
      <p>
        {names.map((name, i) => (
          <span key={name}>
            {i > 0 && ", "}
            {said(step, name, way.steps[step.index - 1])}
          </span>
        ))}
      </p>
    );
  const moreBefore = (step: WayStep) => more && step.index === before;

  if (!columns)
    return (
      <ol className="way-lines" role="list">
        {shown.flatMap((step) => [
          moreBefore(step) && (
            <li key="more" className="way-more">
              {more}
            </li>
          ),
          <li key={step.index} className={look(step)}>
            {head(step)}
            {words(
              step,
              step.index === 0
                ? way.names
                    .filter((name) => Object.hasOwn(step.values, name))
                    .slice(0, mostAtStart)
                : way.names.filter(
                    (name) =>
                      tells(step, name) ||
                      (isEnd(step) &&
                        way.speaksOf.has(name) &&
                        Object.hasOwn(step.values, name)),
                  ),
            )}
          </li>,
        ])}
      </ol>
    );
  return (
    <table className="way-table">
      <thead>
        <tr>
          <th scope="col">
            <span className="sr-only">Step</span>
          </th>
          {columns.map((name) => (
            <th scope="col" key={name}>
              {way.labelOf(name)}
            </th>
          ))}
        </tr>
      </thead>
      <tbody>
        {shown.flatMap((step) => [
          moreBefore(step) && (
            <tr key="more" className="way-more">
              <td colSpan={columns.length + 1}>{more}</td>
            </tr>
          ),
          <tr key={step.index} className={look(step)}>
            <th scope="row">
              {head(step)}
              {step.index > 0 &&
                words(
                  step,
                  way.names.filter(
                    (name) => tells(step, name) && !columns.includes(name),
                  ),
                )}
            </th>
            {columns.map((name) => (
              <td key={name}>
                {Object.hasOwn(step.values, name) && value(step, name)}
              </td>
            ))}
          </tr>,
        ])}
      </tbody>
    </table>
  );
}
