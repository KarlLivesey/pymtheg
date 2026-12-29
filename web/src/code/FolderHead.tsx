// SPDX-License-Identifier: MIT
// How a folder of the code stands, in one sentence, with what asks to be looked
// at below it and what can be done here beside it.
import { useRef, type ReactNode } from "react";
import type { FolderOrder, FolderPage } from "../../../src/shared/code-folder";
import { capital, few } from "../../../src/shared/project-sentence";
import { Menu } from "../ui/Menu";
import { drifted, shownItemState } from "../ui/state";
import { StateMark } from "../ui/StateMark";
import { usePhone } from "../useCompactArchitecture";
import {
  amountInWords,
  besideInWords,
  differInWords,
  folderInWords,
} from "./folder-words";

export function FolderHead({
  page,
  order,
  firstProblem,
  planHere,
  onOrder,
  onProblem,
  onDiffers,
  onItself,
  onDraw,
}: {
  page: FolderPage;
  order: FolderOrder;
  /** The first file of the project that could not be read whole. */
  firstProblem: string | undefined;
  /** To plan something in this place. */
  planHere: ReactNode;
  onOrder: (order: FolderOrder) => void;
  onProblem: (path: string) => void;
  /** To the records that differ from their code. */
  onDiffers: () => void;
  /** To who uses the folder, and what it uses. */
  onItself: () => void;
  onDraw: () => void;
}) {
  const { dir, notRead } = page,
    differ = differInWords(page),
    beside = besideInWords(page),
    amount = amountInWords(page);
  const isPhone = usePhone();
  const tools = useRef<HTMLDivElement>(null),
    more = useRef<HTMLButtonElement>(null);
  /** On a phone the menu has the button of its form. */
  const plan = () => {
    const form = tools.current?.querySelector("details");
    if (!form) return;
    form.open = true;
    form.querySelector("input")?.focus();
  };
  const bySize = order === "size";
  return (
    <header>
      <div className="folder-says">
        <h2>{folderInWords(page)}</h2>
        {notRead > 0 && (
          <p className="folder-look">
            {capital(few(notRead, "file could not", "files could not"))} be read
            whole.{" "}
            {firstProblem?.startsWith(dir && dir + "/") && (
              <button
                type="button"
                className="text-link"
                onClick={() => onProblem(firstProblem)}
              >
                Look at {notRead === 1 ? "it" : "the first"}
              </button>
            )}
          </p>
        )}
        {beside && <p>{beside}</p>}
        {differ && (
          <p>
            <StateMark state={drifted(shownItemState("built"))}>
              {differ}
            </StateMark>{" "}
            <button type="button" className="text-link" onClick={onDiffers}>
              Look at them
            </button>
          </p>
        )}
        {amount !== null && (
          <p>
            {amount} {bySize ? "The largest come first." : "Sorted by name."}{" "}
            <button
              type="button"
              className="text-link"
              onClick={() => onOrder(bySize ? "name" : "size")}
            >
              Sort by {bySize ? "name" : "size"}
            </button>
          </p>
        )}
      </div>
      <div
        ref={tools}
        className="folder-tools"
        onKeyDownCapture={({ key }) => {
          // Escape closes the form, whose own button is not there on a phone:
          // the menu's has the focus then.
          if (key !== "Escape" || !isPhone) return;
          const form = tools.current?.querySelector("details[open]");
          if (form)
            requestAnimationFrame(() => {
              if (!form.matches("[open]")) more.current?.focus();
            });
        }}
      >
        {planHere}
        <Menu
          className="button secondary in-bar"
          label="More"
          ariaLabel="More of this folder"
          buttonRef={more}
          items={[
            ...(isPhone
              ? [{ label: "Plan something here", onSelect: plan }]
              : []),
            ...(dir
              ? [{ label: "Who uses it, and what it uses", onSelect: onItself }]
              : []),
            { label: "Draw it", onSelect: onDraw },
          ]}
        />
      </div>
    </header>
  );
}
