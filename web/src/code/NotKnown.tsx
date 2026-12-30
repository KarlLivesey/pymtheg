// SPDX-License-Identifier: MIT
// Of which links of a file it is not known where they lead: on which lines, why,
// and what a person can do about it.
import { Fragment } from "react";
import type { FileTies } from "../../../src/shared/code-ties";
import { commandFor, whyNotKnown } from "../../../src/shared/not-known-words";
import { Beside } from "./Beside";
import { byReason, notKnownInWords } from "./tie-words";

/** Goes to a line of the text. */
export type OnLine = (line: number) => void;

function At({
  name,
  lines,
  onLine,
}: {
  name: string;
  lines: readonly number[];
  onLine: OnLine;
}) {
  return (
    <span className="tie-open">
      {name}, {lines.length > 1 ? "lines" : "line"}{" "}
      {lines.map((line, i) => (
        <Fragment key={line}>
          {i > 0 && ", "}
          <button
            type="button"
            className="text-link"
            onClick={() => onLine(line)}
          >
            {line.toLocaleString("en")}
          </button>
        </Fragment>
      ))}
    </span>
  );
}

/** The command that brings what was not there when the code was read. */
function Bring({ command }: { command: string }) {
  return (
    <>
      If you trust this project, run <code>{command}</code>, then read the code
      again.
    </>
  );
}
/** A crate whose source was not there: links into it are of a library, and
 * no other line says what is missing. */
export function MissingCrate({
  of,
  onLine,
}: {
  of: FileTies["hints"]["rustDependency"];
  onLine: OnLine;
}) {
  const command = commandFor("rust");
  if (!of || !command) return null;
  return (
    <Beside title={`${of.crate} was not there`}>
      <p>
        Its source could not be read.
        <At name={of.name} lines={[of.line]} onLine={onLine} />
      </p>
      <p>
        <Bring command={command} />
      </p>
    </Beside>
  );
}

/** Links that lead nowhere known: on which line, and why. */
export function NotKnown({
  language,
  missing,
  onLine,
  ...open
}: FileTies["notKnown"] & {
  language: string | null;
  /** The first that something can be done about. */
  missing: FileTies["hints"]["goImport"];
  onLine: OnLine;
}) {
  if (!open.links) return null;
  const more = open.links - open.first.length;
  const command =
    missing?.reason === "dependency-not-downloaded" && commandFor(language);
  const whyMissing =
    command && whyNotKnown([missing.reason], language ?? "").why;
  const reasons = byReason(open.first, language);
  const isTold = reasons.some(({ why }) => why === whyMissing);
  return (
    <Beside title={notKnownInWords(open)}>
      {reasons.map(({ why, help, at }) => (
        <p key={why}>
          {why} {help}
          {at.map(({ id, name, lines }) => (
            <At key={id} name={name} lines={lines} onLine={onLine} />
          ))}
          {command && why === whyMissing && <Bring command={command} />}
        </p>
      ))}
      {/* It is not among the first of them. */}
      {command && !isTold && (
        <p>
          {whyMissing}
          <At name={missing.name} lines={[missing.line]} onLine={onLine} />
          <Bring command={command} />
        </p>
      )}
      {more > 0 && <small>and {more.toLocaleString("en")} more</small>}
    </Beside>
  );
}
