// SPDX-License-Identifier: MIT
// Which address opens a file in one's own editor.
import { notKept } from "./api";
import { useId, useRef, useState, type MouseEvent } from "react";
import {
  editorTrouble,
  longestEditorAddress,
} from "../../src/shared/editor-address";
import { basename } from "./app-helpers";
import { editorLink, keepEditorAddress, lastEditorAddress } from "./own-editor";
import { isComposing } from "./search-keys";

/** Addresses that need not be looked up, each as that editor's own help has
 * it. Names for an address and no more: nothing is different for one of them. */
const known = [
  ["BBEdit", "x-bbedit://open?url=file://{file}&line={line}"],
  ["MacVim", "mvim://open?url=file://{file}&line={line}"],
  ["Nova", "nova://open?path={file}&line={line}"],
  ["TextMate", "txmt://open?url=file://{file}&line={line}"],
  ["VS Code", "vscode://file{file}:{line}"],
] as const;

/** What is chosen where the address is none of those. */
const none = "none",
  another = "another";
const chosenFor = (address: string) =>
  !address ? none : (known.find(([, its]) => its === address)?.[0] ?? another);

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
  const [choice, setChoice] = useState(() => chosenFor(lastEditorAddress())),
    // What one wrote oneself stays there while another is tried.
    [text, setText] = useState(() =>
      choice === another ? lastEditorAddress() : "",
    ),
    [said, setSaid] = useState<{ words: string; isTrouble: boolean }>();
  const addressOf = (choice: string) =>
    choice === another
      ? text.trim()
      : (known.find(([name]) => name === choice)?.[1] ?? "");
  const address = addressOf(choice);
  const stillKept = chosenFor(lastEditorAddress());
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
      say({ words: notKept(error), isTrouble: true });
    }
  };
  const keepIfChanged = () => {
    if (isChanged.current) void keep(address);
  };
  return (
    <>
      <select
        data-wanted={(isWanted && choice !== another) || undefined}
        aria-label="Your editor"
        value={choice}
        onChange={({ target }) => {
          const next = target.value;
          setChoice(next);
          turn.current++;
          isChanged.current = false;
          setSaid(undefined);
          // An address is still to be written then.
          if (next !== another || text.trim()) void keep(addressOf(next));
        }}
        onBlur={keepIfChanged}
      >
        <option value={none}>None</option>
        {known.map(([name]) => (
          <option key={name}>{name}</option>
        ))}
        <option value={another}>Another editor</option>
      </select>
      {choice === another && (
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
            onBlur={keepIfChanged}
            onKeyDown={(event) => {
              if (event.key !== "Enter" || isComposing(event)) return;
              event.preventDefault();
              void keep(address);
            }}
          />
          <small id={id}>
            The address that opens a file there, with <code>{"{file}"}</code>{" "}
            for its path and <code>{"{line}"}</code> for the line.
          </small>
        </>
      )}
      <small>
        {choice === none
          ? "With one chosen, Studio opens a file there, at its line."
          : choice === another && !text.trim()
            ? stillKept !== none &&
              stillKept !== another &&
              `Until you write its address, ${stillKept} stays your editor.`
            : !editorTrouble(address) &&
              `Studio opens a file there${address.includes("{line}") ? ", at its line" : ""}.`}
      </small>
      <small
        role="status"
        className={said?.isTrouble ? "settings-trouble" : undefined}
      >
        {said?.words}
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
