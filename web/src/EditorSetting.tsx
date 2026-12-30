// SPDX-License-Identifier: MIT
// Which address opens a file in one's own editor.
import { Fragment, useId, useRef, useState, type MouseEvent } from "react";
import {
  editorTrouble,
  longestEditorAddress,
} from "../../src/shared/editor-address";
import { basename } from "./app-helpers";
import { editorLink, keepEditorAddress, lastEditorAddress } from "./own-editor";
import { isComposing } from "./search-keys";

/** Addresses that need not be looked up, each as that editor's own help has
 * it. Words for the field and no more: nothing is different for one of them. */
const known = [
  ["BBEdit", "x-bbedit://open?url=file://{file}&line={line}"],
  ["MacVim", "mvim://open?url=file://{file}&line={line}"],
  ["Nova", "nova://open?path={file}&line={line}"],
  ["TextMate", "txmt://open?url=file://{file}&line={line}"],
  ["VS Code", "vscode://file{file}:{line}"],
] as const;

/** Leaving the field says how that went, and what one presses would move away
 * under the pointer. */
const staysInField = (event: MouseEvent) => event.preventDefault();

export function EditorSetting({
  isWanted,
  root,
  file,
}: {
  /** The dialog was opened for it. */
  isWanted: boolean;
  root: string | undefined;
  /** A file of the project, to try the address with. */
  file: string | undefined;
}) {
  const id = useId();
  const [text, setText] = useState(lastEditorAddress),
    [said, setSaid] = useState<{ words: string; isTrouble: boolean }>();
  const address = text.trim();
  /** Only what came of the last thing one did here is said. */
  const turn = useRef(0);
  /** Written in since it was opened or kept: only then leaving it keeps it. */
  const isChanged = useRef(false);
  const keep = async (address: string) => {
    if (address === lastEditorAddress()) return setSaid(undefined);
    const mine = ++turn.current;
    const say = (next: typeof said) => {
      if (turn.current === mine) setSaid(next);
    };
    const trouble = address && editorTrouble(address);
    if (trouble) return setSaid({ words: trouble, isTrouble: true });
    setSaid(undefined);
    isChanged.current = false;
    try {
      await keepEditorAddress(address);
      say({
        words: address ? "Kept, for every project." : "None is set any more.",
        isTrouble: false,
      });
    } catch (error) {
      isChanged.current = true;
      const why = error instanceof Error ? error.message : String(error);
      say({ words: `Not kept: ${why}`, isTrouble: true });
    }
  };
  return (
    <>
      <input
        className="text-input"
        data-wanted={isWanted || undefined}
        aria-label="Address of your editor"
        aria-describedby={id}
        aria-invalid={said?.isTrouble || undefined}
        autoCapitalize="off"
        autoComplete="off"
        spellCheck={false}
        maxLength={longestEditorAddress}
        placeholder="editor://open?file={file}&line={line}"
        value={text}
        onChange={(event) => {
          setText(event.target.value);
          turn.current++;
          isChanged.current = true;
          setSaid(undefined);
        }}
        onBlur={() => {
          if (isChanged.current) void keep(address);
        }}
        onKeyDown={(event) => {
          if (event.key !== "Enter" || isComposing(event)) return;
          event.preventDefault();
          void keep(address);
        }}
      />
      <small
        role="status"
        className={said?.isTrouble ? "settings-trouble" : undefined}
      >
        {said?.words}
      </small>
      <small id={id}>
        The address that opens a file there, with <code>{"{file}"}</code> for
        its path and <code>{"{line}"}</code> for the line.
      </small>
      <small onMouseDown={staysInField}>
        Fill in the address for{" "}
        {known.map(([name, its], i) => (
          <Fragment key={name}>
            {i === known.length - 1 && "or "}
            <span className="settings-known">
              <button
                type="button"
                className="text-link"
                onClick={() => {
                  setText(its);
                  void keep(its);
                }}
              >
                {name}
              </button>
              {i < known.length - 2 ? "," : i === known.length - 1 && "."}
            </span>{" "}
          </Fragment>
        ))}
        Any other works too.
      </small>
      {root && file && address && !editorTrouble(address) && (
        <a
          className="text-link"
          {...editorLink(address, root, file)}
          onMouseDown={staysInField}
          onClick={() => void keep(address)}
        >
          Try it with {basename(file)}
        </a>
      )}
    </>
  );
}
