// SPDX-License-Identifier: MIT
// Save, beside the name of the open design: there while there is something to
// save, and it never moves or shrinks under the pointer.
import { useState } from "react";
import { basename } from "./app-helpers";
import { Button } from "./ui/Button";
import { withMod } from "./ui/keys";
import { usePhone } from "./useCompactArchitecture";
import "./save-by-name.css";

export interface SaveFacts {
  dirty: boolean;
  saving: boolean;
  /** The file on disk is another than the one these edits began with. */
  isStale: boolean;
  /** The last save of this file was refused or did not arrive. */
  hasFailed: boolean;
  /** This file was saved since it was opened; `newer` with edits after that. */
  saved: { newer: boolean } | null;
}
interface SaveState {
  words: string;
  button: "Save" | "Compare…" | "Try again";
  /** It can be pressed: there is something to do. */
  isOn: boolean;
  /** Something went wrong: said in the colour of a fault. */
  isWrong?: boolean;
}
export function saveState(facts: SaveFacts): SaveState {
  const { dirty, saving, isStale, hasFailed, saved } = facts;
  if (saving) return { words: "Saving…", button: "Save", isOn: false };
  if (!dirty)
    return { words: saved ? "Saved" : "", button: "Save", isOn: false };
  if (isStale)
    return {
      words: "Changed on disk",
      button: "Compare…",
      isOn: true,
      isWrong: true,
    };
  if (hasFailed)
    return {
      words: "Not saved",
      button: "Try again",
      isOn: true,
      isWrong: true,
    };
  return {
    words: saved?.newer ? "Saved, newer edits" : "Unsaved",
    button: "Save",
    isOn: true,
  };
}

export function SaveByName({
  file,
  facts,
  isQuiet,
  onSave,
  onCompare,
}: {
  file: string;
  facts: SaveFacts;
  /** A dialog is open: nothing is announced behind it. */
  isQuiet: boolean;
  onSave: () => void;
  onCompare: () => void;
}) {
  const isPhone = usePhone();
  // It stays while it has the focus: a keyboard keeps its place.
  const [isHeld, setHeld] = useState(false);
  const { words, button, isOn, isWrong } = saveState(facts);
  const isShown = isOn || facts.saving || isHeld;
  const name = basename(file);
  const isSaved = !facts.dirty && !facts.saving;
  return (
    <>
      {isShown && (
        <Button
          bar
          className="save-by-name"
          title={
            isOn && button === "Save" ? `Save (${withMod("S")})` : undefined
          }
          reason={
            isOn
              ? undefined
              : facts.saving
                ? "It is being saved."
                : "Nothing has changed since the last save."
          }
          onClick={(event) => {
            // Safari gives a pressed button no focus of its own.
            event.currentTarget.focus();
            if (button === "Compare…") onCompare();
            else onSave();
          }}
          onFocus={() => setHeld(true)}
          onBlur={() => setHeld(false)}
        >
          {/* A phone has no words beside it. */}
          {isPhone && isSaved ? "Saved" : button}
          {!isPhone && button === "Save" && (
            <kbd aria-hidden="true">{withMod("S")}</kbd>
          )}
        </Button>
      )}
      <span
        className={`file-save-state ${isWrong ? "wrong" : "muted"} ${isShown ? "beside" : ""}`}
        role={!isQuiet && (facts.saving || facts.saved) ? "status" : undefined}
      >
        <span aria-hidden="true">{words}</span>
        <span className="sr-only">
          {words === "Saved, newer edits"
            ? `Saved ${name}; newer edits remain in your buffer.`
            : words === "Unsaved"
              ? `Unsaved changes in ${name}`
              : words && `${words.replace("…", "")} ${name}`}
        </span>
      </span>
    </>
  );
}
