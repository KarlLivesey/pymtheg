// SPDX-License-Identifier: MIT
import { useCallback, useRef } from "react";
import { useFocusOnRemoval } from "./useFocusOnRemoval";

export function useDeclarationFocus(editingResource: boolean) {
  const firstChoice = useRef<HTMLButtonElement>(null);
  const retry = useFocusOnRemoval(firstChoice);

  // The fields are not mounted when the choices or lifecycle retry disappear.
  // Carry focus across that render only if the user stayed on those controls.
  const enterForm = useRef(false);
  const leaving = useCallback((node: HTMLElement | null) => {
    if (!node) return;
    return () => {
      enterForm.current = node.contains(document.activeElement);
    };
  }, []);
  const fields = useCallback((node: HTMLFieldSetElement | null) => {
    if (!node || !enterForm.current) return;
    enterForm.current = false;
    node
      .querySelector<HTMLElement>(
        "input:enabled:not([readonly]), select:enabled",
      )
      ?.focus();
  }, []);

  return {
    firstChoice,
    retry: editingResource ? leaving : retry,
    choices: leaving,
    fields,
  };
}
