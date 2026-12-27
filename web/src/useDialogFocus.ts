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
  versionsOpen: boolean;
  /** Another value once it asks for something else: it has the focus anew. */
  askOpen: unknown;
};

/** Gives back what a dialog calls when its result, not what opened it, is
 * to have the focus next. */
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
    versionsOpen,
    askOpen,
  } = dialogs;
  const escape = useEffectEvent(onEscape);
  // What had the focus before the first of dialogs that follow each other.
  const opener = useRef<HTMLElement | null>(null);
  const leaving = useRef(false);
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
      !preferencesOpen &&
      !versionsOpen &&
      !askOpen
    )
      return;
    const now = document.activeElement as HTMLElement | null;
    // One pressed since is newer than what is remembered.
    const isPressed =
      now && now !== document.body && !now.closest("[role=dialog]");
    const previous = isPressed ? now : (opener.current ?? now);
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
      // What the dialog did may have given the focus to its result already,
      // or be about to.
      const active = document.activeElement;
      const taken =
        active && active !== document.body && !dialog?.contains(active);
      if (taken || leaving.current) {
        opener.current = null;
        leaving.current = false;
        return;
      }
      if (previous?.isConnected) previous.focus();
      // With another dialog open by now it cannot have it yet.
      if (document.activeElement === previous || !previous?.isConnected)
        opener.current = null;
      if (previous?.isConnected) return;
      if (document.activeElement === document.body)
        if (fallback) fallback.focus();
        // What opened it is gone once all is chosen, and nothing follows it.
        else if (versionsOpen)
          document.querySelector("main")?.focus({ preventScroll: true });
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
    versionsOpen,
    askOpen,
  ]);
  return () => {
    leaving.current = true;
  };
}
