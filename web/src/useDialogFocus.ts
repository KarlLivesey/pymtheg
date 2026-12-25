// SPDX-License-Identifier: MIT
// Keyboard handling while a workspace dialog is open: focus its first
// control, keep Tab inside it, close dialogs on Escape and restore focus.
import { useEffect, useEffectEvent, useRef } from "react";

// Each value identifies an open dialog; a change refocuses the dialog shown.
export type OpenDialogs = {
  setupOpen: boolean;
  help: boolean;
  newFile: boolean;
  settingsOpen: boolean;
  referenceSymbol: unknown;
  diskConflict: unknown;
  connectHelp: boolean;
  interfaceSession: unknown;
  typeSession: unknown;
  pendingType: unknown;
  declarationOpen: boolean;
  operationOpen: boolean;
  interfaceConflict: unknown;
  recoveryReview: unknown;
  keysOpen: boolean;
  preferencesOpen: boolean;
};

export function useDialogFocus(dialogs: OpenDialogs, onEscape: () => void) {
  const {
    setupOpen,
    help,
    newFile,
    settingsOpen,
    referenceSymbol,
    diskConflict,
    connectHelp,
    interfaceSession,
    typeSession,
    pendingType,
    declarationOpen,
    operationOpen,
    interfaceConflict,
    recoveryReview,
    keysOpen,
    preferencesOpen,
  } = dialogs;
  const escape = useEffectEvent(onEscape);
  // What had the focus before the first of dialogs that follow each other.
  const opener = useRef<HTMLElement | null>(null);
  useEffect(() => {
    if (
      !setupOpen &&
      !help &&
      !newFile &&
      !settingsOpen &&
      !referenceSymbol &&
      !diskConflict &&
      !connectHelp &&
      !interfaceSession &&
      !typeSession &&
      !pendingType &&
      !declarationOpen &&
      !operationOpen &&
      !interfaceConflict &&
      !recoveryReview &&
      !keysOpen &&
      !preferencesOpen
    )
      return;
    const previous =
      opener.current ?? (document.activeElement as HTMLElement | null);
    opener.current = previous;
    // Applying a dialog can remove the result that opened it.
    const fallback = previous?.closest<HTMLElement>("[data-dialog-fallback]");
    const dialog = document.querySelector<HTMLElement>("[role=dialog]");
    const focusable = () =>
      Array.from(
        dialog?.querySelectorAll<HTMLElement>(
          "button:not([disabled]), input:not([disabled]), select:not([disabled]), textarea:not([disabled]), a[href]" +
            (diskConflict ? ", summary" : ""),
        ) ?? [],
      );
    // The way out is the first control, but not the first one wanted.
    (
      focusable().find((control) => !control.closest(".modal-head")) ??
      focusable()[0]
    )?.focus();
    const key = (event: KeyboardEvent) => {
      if (event.key === "Escape") escape();
      if (event.key === "Tab") {
        const nodes = focusable(),
          first = nodes[0],
          last = nodes.at(-1);
        if (event.shiftKey && document.activeElement === first) {
          event.preventDefault();
          last?.focus();
        } else if (!event.shiftKey && document.activeElement === last) {
          event.preventDefault();
          first?.focus();
        }
      }
    };
    document.addEventListener("keydown", key);
    return () => {
      document.removeEventListener("keydown", key);
      if (previous?.isConnected) previous.focus();
      // With another dialog open by now it cannot have it yet.
      if (document.activeElement === previous || !previous?.isConnected)
        opener.current = null;
      if (previous?.isConnected) return;
      if (document.activeElement === document.body) fallback?.focus();
    };
  }, [
    setupOpen,
    help,
    newFile,
    settingsOpen,
    referenceSymbol,
    diskConflict,
    connectHelp,
    interfaceSession,
    typeSession,
    pendingType,
    declarationOpen,
    operationOpen,
    interfaceConflict,
    recoveryReview,
    keysOpen,
    preferencesOpen,
  ]);
}
