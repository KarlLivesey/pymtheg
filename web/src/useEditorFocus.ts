// SPDX-License-Identifier: MIT
// Editor keyboard and focus behaviour outside the editors themselves: saving
// with Ctrl/⌘ S while editing blocks, and returning focus to the text editor
// after an applied form edit has been checked.
import { useEffect, useEffectEvent, useState } from "react";
import type { ProjectView, StudioRun } from "../../src/studio/protocol";

export function useBlockSaveShortcut({
  editorMode,
  modalOpen,
  architectureOpen,
  file,
  frozen,
  project,
  save,
}: {
  editorMode: "text" | "blocks";
  modalOpen: boolean;
  architectureOpen: boolean;
  file: string;
  frozen: boolean;
  project: ProjectView | null;
  save: () => Promise<void>;
}) {
  const saveFromShortcut = useEffectEvent(() => void save());
  useEffect(() => {
    if (editorMode !== "blocks" || modalOpen || architectureOpen) return;
    const onKey = (event: KeyboardEvent) => {
      if (
        (event.ctrlKey || event.metaKey) &&
        !event.altKey &&
        !event.shiftKey &&
        event.key.toLowerCase() === "s"
      ) {
        event.preventDefault();
        if (file && !frozen) saveFromShortcut();
      }
    };
    document.addEventListener("keydown", onKey);
    return () => document.removeEventListener("keydown", onKey);
  }, [editorMode, modalOpen, architectureOpen, file, frozen, project]);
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
    if (!textFocusRequests) return;
    const focus = () => {
      const content = document.querySelector<HTMLElement>(
        ".text-editor-container:not([hidden]) .cm-content",
      );
      if (content && document.activeElement === document.body)
        content.focus();
      return !!content;
    };
    if (focus()) return;
    // The text editor is still loading: focus it once it is there.
    const container = document.querySelector(".text-editor-container");
    if (!container || container.querySelector(".cm-content")) return;
    const arrival = new MutationObserver(() => {
      if (focus()) arrival.disconnect();
    });
    arrival.observe(container, { childList: true, subtree: true });
    return () => arrival.disconnect();
  }, [textFocusRequests]);
}
