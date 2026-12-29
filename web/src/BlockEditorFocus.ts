// SPDX-License-Identifier: MIT
import { useEffectEvent, useLayoutEffect } from "react";
import type {
  BlockDocument,
  BlockSection,
  DesignBlock,
} from "../../src/studio/block-document";

export type FocusTarget = {
  blockId?: string;
  sectionId?: string;
  action?: string;
  /** Its last field: what an edit has added, or chosen by itself. */
  isLast?: boolean;
  /** So far on among what can be used in it: one is there already, and what is
   * open stays so. */
  nth?: number;
};
const usable = "button, input, select, textarea, summary";
/** Where one is among the steps, to be found again when they are drawn anew. */
export function placeOf(root: HTMLElement, at: Element): FocusTarget | null {
  const line = at.closest<HTMLElement>("[data-block-id]");
  return line?.dataset.blockId && root.contains(line)
    ? {
        blockId: line.dataset.blockId,
        nth: [...line.querySelectorAll(usable)].indexOf(at),
      }
    : null;
}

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
  blocks,
  visible,
  structuring,
  appliedFocus,
  onAppliedFocus,
  chosen,
  onGoTo,
}: {
  rootRef: React.RefObject<HTMLDivElement | null>;
  pendingFocusRef: React.RefObject<PendingFocus | null>;
  file: string;
  value: string;
  document: BlockDocument | null;
  /** Its flows and the others, as the page has them. */
  blocks: readonly DesignBlock[];
  visible: number;
  structuring: boolean;
  appliedFocus:
    | { file: string; text: string; name?: string | undefined }
    | undefined;
  onAppliedFocus: (() => void) | undefined;
  chosen: string | null;
  /** The step that an edit names, once it is there; null for none. */
  onGoTo: (id: string | null) => void;
}) {
  const goTo = useEffectEvent(onGoTo);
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
    const index = blocks.findIndex((block) => block.title === request.name);
    if (index >= visible) return;
    const target =
      index >= 0
        ? [
            ...rootRef.current.querySelectorAll<HTMLElement>("[data-block-id]"),
          ].find((node) => node.dataset.blockId === blocks[index]!.id)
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
  }, [appliedFocus, file, document, blocks, visible, rootRef]);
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
          rootRef.current.querySelector<HTMLElement>(".step-status");
        status?.focus();
        pending.trigger = status;
      }
      return;
    }
    if (structuring) return;
    const { blockId, action, nth } = pending.target;
    // What it shows to be changed is drawn first, then the focus goes there.
    const shown = action === "row" ? null : blockId;
    if (nth === undefined && shown !== undefined && shown !== chosen) {
      goTo(shown);
      return;
    }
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
    const control =
      nth !== undefined
        ? node?.querySelectorAll<HTMLElement>(usable)[nth]
        : action
          ? // First or last, it can go on only the other way.
            [action, "up", "down", "row"]
              .map((one) =>
                node?.querySelector<HTMLElement>(
                  `[data-block-action="${one}"]:not(:disabled)`,
                ),
              )
              .find((one) => !!one)
          : pending.target.isLast
            ? [
                ...(node?.querySelectorAll<HTMLElement>(
                  ".step-fields input:not(:disabled)",
                ) ?? []),
              ].at(-1)
            : node?.querySelector<HTMLElement>(
                "input:not(:disabled), select:not(:disabled), textarea:not(:disabled), .visual-add > summary",
              );
    // All of the line where there is room, and its field for certain.
    node?.scrollIntoView({ block: "nearest" });
    (
      control ??
      node ??
      rootRef.current.querySelector<HTMLElement>("[data-row]")
    )?.focus();
  }, [document, file, value, structuring, chosen, rootRef, pendingFocusRef]);
}
