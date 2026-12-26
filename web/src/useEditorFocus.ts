// SPDX-License-Identifier: MIT
// Editor keyboard and focus behaviour outside the editors themselves: saving
// with Ctrl/⌘ S while editing blocks, and returning focus to the text editor
// after an applied form edit has been checked.
import { useEffect, useEffectEvent, useState } from "react";
import type { StudioRun } from "../../src/studio/protocol";

export function useBlockSaveShortcut({
  editorMode,
  modalOpen,
  architectureOpen,
  file,
  frozen,
  save,
}: {
  editorMode: "text" | "blocks";
  modalOpen: boolean;
  architectureOpen: boolean;
  file: string;
  frozen: boolean;
  save: () => Promise<void>;
}) {
  // Always there, and asks at the press: put back only after a form has gone,
  // it would miss a key pressed at once.
  const press = useEffectEvent((event: KeyboardEvent) => {
    if (editorMode !== "blocks" || modalOpen || architectureOpen) return;
    if (
      !(event.ctrlKey || event.metaKey) ||
      event.altKey ||
      event.shiftKey ||
      event.key.toLowerCase() !== "s"
    )
      return;
    event.preventDefault();
    if (file && !frozen) void save();
  });
  useEffect(() => {
    const onKey = (event: KeyboardEvent) => press(event);
    document.addEventListener("keydown", onKey);
    return () => document.removeEventListener("keydown", onKey);
  }, []);
}

// An applied form edit returns focus to the text editor once the check of
// the edited source completes; a different file or text drops the request.
export function useAppliedFocusReturn({
  appliedFocus,
  setAppliedFocus,
  modalOpen,
  file,
  path,
  value,
  editorMode,
  current,
}: {
  appliedFocus: { file: string; text: string } | null;
  setAppliedFocus: (focus: null) => void;
  modalOpen: boolean;
  file: string;
  // Absolute path of the open file.
  path: string;
  value: string;
  editorMode: "text" | "blocks";
  current: StudioRun | null;
}) {
  const [textFocusRequests, setTextFocusRequests] = useState(0);
  if (appliedFocus && !modalOpen) {
    if (appliedFocus.file !== file || appliedFocus.text !== value)
      setAppliedFocus(null);
    else if (
      editorMode === "text" &&
      current?.status === "completed" &&
      current.report?.snapshot.files.some(
        (s) => s.text === appliedFocus.text && s.file === path,
      )
    ) {
      setAppliedFocus(null);
      setTextFocusRequests((n) => n + 1);
    }
  }
  useEffect(() => {
    // Not from where someone has gone meanwhile: only from nowhere, or from
    // the menu the form was opened with.
    const at = document.activeElement;
    if (
      textFocusRequests &&
      (at === document.body || at?.closest(".edit-text"))
    )
      document
        .querySelector<HTMLElement>(
          ".text-editor-container:not([hidden]) .cm-content",
        )
        ?.focus();
  }, [textFocusRequests]);
}
