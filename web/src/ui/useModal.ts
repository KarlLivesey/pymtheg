// SPDX-License-Identifier: MIT
// A modal of the browser's own (<dialog>) that is open while its caller says
// so: whoever opens and closes it, Back too, does it there.
import { useLayoutEffect, useRef, type ComponentProps } from "react";

export function useModal(isOpen: boolean, onClose: () => void) {
  const dialog = useRef<HTMLDialogElement>(null);
  useLayoutEffect(() => {
    const modal = dialog.current;
    if (!modal || modal.open === isOpen) return;
    if (!isOpen) return modal.close();
    modal.showModal();
    modal.scrollTop = 0;
  });
  return {
    ref: dialog,
    onCancel: onClose,
    onClose: (event) => {
      // The browser says so later: by then it can be open again, or something
      // else in its place.
      if (isOpen && !event.currentTarget.open) onClose();
    },
    // A press beside it.
    onClick: (event) => {
      if (event.target === event.currentTarget) onClose();
    },
  } satisfies ComponentProps<"dialog">;
}
