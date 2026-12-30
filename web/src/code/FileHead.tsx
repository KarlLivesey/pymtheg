// SPDX-License-Identifier: MIT
// How a file of the code stands, in one sentence, with what asks to be looked at
// below it. Each is one line, whatever stands beside the text: the text below
// it never moves.
import { useRef, type ReactNode } from "react";
import type { FileText, NamesOfFile } from "../../../src/shared/code-file";
import type { PlanOverlay } from "../code-graph-plan";
import { plannedNode } from "../code-graph-plan";
import { useOwnEditor } from "../own-editor";
import { Menu } from "../ui/Menu";
import { shownItemState } from "../ui/state";
import { StateMark } from "../ui/StateMark";
import { usePhone } from "../useCompactArchitecture";
import { fileInWords, linesOf, usersInWords } from "./file-words";

/** Records planned here that are named; the plan has the others. */
const NAMED = 3;

export function FileHead({
  file,
  names,
  overlay,
  planHere,
  readAgain,
  onItself,
  onPlanned,
  onAllPlanned,
  onDraw,
}: {
  file: FileText;
  /** Once they are read. */
  names: NamesOfFile | undefined;
  overlay: PlanOverlay | null;
  planHere: ReactNode;
  /** To read the code again, where the file is another by now. */
  readAgain: ReactNode;
  /** To who uses the file and what it uses, or to why it was not read. */
  onItself: () => void;
  onPlanned: (id: string) => void;
  /** To all that is planned here. */
  onAllPlanned: () => void;
  onDraw: () => void;
}) {
  const isPhone = usePhone();
  const editor = useOwnEditor();
  const tools = useRef<HTMLDivElement>(null);
  const [title, rest] = fileInWords(file, names),
    { fault, now } = file;
  const planned = overlay?.planned.slice(0, NAMED) ?? [],
    more = (overlay?.plannedTotal ?? 0) - planned.length;
  return (
    <header>
      <div className="folder-says">
        <h2 title={title + rest}>
          {title}
          {/* It gives way first, so that the title stays in its line. */}
          <span className="file-title-rest">{rest}</span>
        </h2>
        {now !== "same" && (
          <div className="folder-look file-changed">
            <span>
              {now === "gone"
                ? "The file is not there any more: this is how it was when it was last read."
                : "The file has changed: this is how it was when it was last read."}
            </span>
            {readAgain}
          </div>
        )}
        {fault && (
          <p className="folder-look">
            <span>
              It could {fault.isFailed ? "not be read" : "be read only in part"}
              {fault.line === null
                ? "."
                : fault.line > linesOf(file.text ?? "")
                  ? ": there is a fault at its end."
                  : `: there is a fault in line ${fault.line.toLocaleString("en")}.`}
            </span>{" "}
            <button type="button" className="text-link" onClick={onItself}>
              Look at it
            </button>
          </p>
        )}
        {names && <p>{usersInWords(names)}</p>}
        {planned.length > 0 && (
          <p className="file-planned">
            <span>Planned here:</span>
            {planned.map((item) => (
              <StateMark
                key={item.item}
                state={shownItemState(item.state, item.kind)}
              >
                <button
                  type="button"
                  className="text-link"
                  onClick={() => onPlanned(plannedNode(item))}
                >
                  {item.title || item.item}
                </button>
              </StateMark>
            ))}
            {more > 0 && (
              <button
                type="button"
                className="text-link"
                onClick={onAllPlanned}
              >
                and {more.toLocaleString("en")} more
              </button>
            )}
          </p>
        )}
      </div>
      <div ref={tools} className="folder-tools">
        {planHere}
        <Menu
          className="button secondary in-bar"
          label="More"
          ariaLabel="More of this file"
          items={[
            ...(isPhone
              ? [
                  {
                    label: "Plan something here",
                    onSelect: () => {
                      const form = tools.current?.querySelector("details");
                      if (!form) return;
                      form.open = true;
                      form.querySelector("input")?.focus();
                    },
                  },
                ]
              : []),
            { label: "Who uses it, and what it uses", onSelect: onItself },
            {
              label: "Open in your editor",
              onSelect: () => editor.open(file.path, file.fault?.line ?? 1),
            },
            // On a phone what is chosen is drawn, from its own side.
            ...(isPhone ? [] : [{ label: "Draw it", onSelect: onDraw }]),
          ]}
        />
      </div>
    </header>
  );
}
