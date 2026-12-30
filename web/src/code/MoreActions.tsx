// SPDX-License-Identifier: MIT
// What one seldom does with a declaration, behind one button: to copy how it
// is found again, and to begin a call path at it.
import { useEffect, useRef, useState } from "react";
import type { FocusTarget } from "../CodeGraphPanel";
import { useOwnEditor } from "../own-editor";
import { Menu, type MenuAction } from "../ui/Menu";

export function MoreActions({
  target,
  line,
  start,
  onStart,
  onUsers,
  onDraw,
}: {
  target: FocusTarget;
  line: number | null;
  /** Where the call path begins that one looks for. */
  start: FocusTarget | null;
  onStart: (node: FocusTarget) => void;
  /** To the list of all who use it. */
  onUsers?: () => void;
  /** To a drawing of it with what goes with it. */
  onDraw?: () => void;
}) {
  const [copied, setCopied] = useState<{ what: string; refused?: string }>();
  // A browser may refuse the clipboard: the text is there to be copied then.
  const text = useRef<HTMLInputElement>(null);
  useEffect(() => {
    if (copied?.refused !== undefined) text.current?.focus();
  }, [copied]);
  const copy = (what: string, value: string): MenuAction => ({
    label: `Copy ${what}`,
    onSelect: () =>
      // Without a clipboard the call itself throws.
      void Promise.resolve()
        .then(() => navigator.clipboard.writeText(value))
        .then(
          () => setCopied({ what }),
          () => setCopied({ what, refused: value }),
        ),
  });
  const { open } = useOwnEditor();
  const isStart = start?.id === target.id;
  return (
    <>
      <Menu
        className="button quiet in-bar"
        label="More"
        ariaLabel="More to do with it"
        items={[
          copy("selector", target.id),
          ...(line === null
            ? []
            : [copy("location", `${target.file}:${line}`)]),
          ...(line === null
            ? []
            : [
                {
                  label: "Open in your editor",
                  onSelect: () => open(target.file, line),
                },
              ]),
          ...(onUsers ? [{ label: "Who uses it", onSelect: onUsers }] : []),
          ...(onDraw ? [{ label: "Draw it", onSelect: onDraw }] : []),
          {
            label: start ? "Start here instead" : "Start a call path here",
            onSelect: () => onStart(target),
            disabled: isStart,
            reason: isStart
              ? "It starts here. Choose another declaration to trace one."
              : undefined,
          },
        ]}
      />
      {copied?.refused !== undefined ? (
        <label className="copied">
          Copy {copied.what} manually{" "}
          <input
            ref={text}
            readOnly
            value={copied.refused}
            onFocus={(event) => event.currentTarget.select()}
          />
        </label>
      ) : (
        <span role="status" className="copied">
          {copied && `The ${copied.what} is copied.`}
        </span>
      )}
    </>
  );
}
