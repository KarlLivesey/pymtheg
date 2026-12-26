// SPDX-License-Identifier: MIT
import { useEffectEvent, useLayoutEffect } from "react";
import type {
  BlockDocument,
  BlockSection,
} from "../../src/studio/block-document";

export type FocusTarget = {
  blockId?: string;
  sectionId?: string;
  action?: string;
};

/** Focus target for a step inserted at the end of `section`. */
export const insertedBlock = (section: BlockSection): FocusTarget => ({
  blockId: `${section.id}/${section.blocks.length - (["return", "propagate"].includes(section.blocks.at(-1)?.kind ?? "") ? 1 : 0)}`,
});

/** A source edit waiting for its checked projection before focus moves. */
export interface PendingFocus {
  file: string;
  text: string;
  before: string;
  target: FocusTarget;
  trigger: Element | null;
}

/**
 * Moves keyboard focus to the block an applied edit names, and to the card a
 * structural edit produced once its exact projection arrives.
 */
export function useBlockEditorFocus({
  rootRef,
  pendingFocusRef,
  file,
  value,
  document,
  visible,
  structuring,
  appliedFocus,
  onAppliedFocus,
}: {
  rootRef: React.RefObject<HTMLDivElement | null>;
  pendingFocusRef: React.RefObject<PendingFocus | null>;
  file: string;
  value: string;
  document: BlockDocument | null;
  visible: number;
  structuring: boolean;
  appliedFocus:
    | { file: string; text: string; name?: string | undefined }
    | undefined;
  onAppliedFocus: (() => void) | undefined;
}) {
  const appliedFocusHandled = useEffectEvent(() => onAppliedFocus?.());
  useLayoutEffect(() => {
    const request = appliedFocus;
    if (
      !request ||
      request.file !== file ||
      request.text !== document?.text ||
      !rootRef.current
    )
      return;
    const index = document.blocks.findIndex(
      (block) => block.title === request.name,
    );
    if (index >= visible) return;
    const target =
      index >= 0
        ? [
            ...rootRef.current.querySelectorAll<HTMLElement>("[data-block-id]"),
          ].find((node) => node.dataset.blockId === document.blocks[index]!.id)
        : null;
    // What was applied is seen, also by someone who has gone on meanwhile.
    let parent = target?.parentElement;
    while (parent && parent !== rootRef.current) {
      if (parent instanceof HTMLDetailsElement) parent.open = true;
      parent = parent.parentElement;
    }
    const active = window.document.activeElement;
    if (
      active &&
      active !== window.document.body &&
      !active.closest("[role=dialog]")
    ) {
      appliedFocusHandled();
      return;
    }
    if (target) {
      target.focus();
      target.scrollIntoView({ block: "nearest" });
    } else
      rootRef.current
        .querySelector<HTMLElement>("button:not(:disabled)")
        ?.focus();
    appliedFocusHandled();
  }, [appliedFocus, file, document, visible, rootRef]);
  useLayoutEffect(() => {
    const pending = pendingFocusRef.current;
    if (!pending) return;
    if (
      pending.file !== file ||
      (value !== pending.text && value !== pending.before)
    ) {
      pendingFocusRef.current = null;
      return;
    }
    if (
      !document ||
      document.text !== pending.text ||
      value !== pending.text ||
      !rootRef.current
    ) {
      // The old card leaves the tree while the changed source is checked.
      // Keep keyboard focus in this editor until its exact projection arrives.
      const active = window.document.activeElement;
      if (
        value === pending.text &&
        rootRef.current &&
        (!active ||
          active === window.document.body ||
          active === pending.trigger)
      ) {
        const status =
          rootRef.current.querySelector<HTMLElement>(".visual-status");
        status?.focus();
        pending.trigger = status;
      }
      return;
    }
    if (structuring) return;
    pendingFocusRef.current = null;
    const active = window.document.activeElement;
    if (active && active !== window.document.body && active !== pending.trigger)
      return;
    const node = pending.target.blockId
      ? [
          ...rootRef.current.querySelectorAll<HTMLElement>("[data-block-id]"),
        ].find((element) => element.dataset.blockId === pending.target.blockId)
      : [
          ...rootRef.current.querySelectorAll<HTMLElement>("[data-section-id]"),
        ].find(
          (element) => element.dataset.sectionId === pending.target.sectionId,
        );
    const control = pending.target.action
      ? node?.querySelector<HTMLElement>(
          `[data-block-action="${pending.target.action}"]:not(:disabled)`,
        )
      : node?.querySelector<HTMLElement>(
          "input:not(:disabled), select:not(:disabled), textarea:not(:disabled), .visual-add > summary",
        );
    (
      control ??
      node ??
      rootRef.current.querySelector<HTMLElement>(".visual-status button")
    )?.focus();
  }, [document, file, value, structuring, rootRef, pendingFocusRef]);
}
