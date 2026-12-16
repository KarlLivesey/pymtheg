// SPDX-License-Identifier: MIT
import type { RefObject } from "react";
import { useFocusOnRemoval } from "./useFocusOnRemoval";

export function GraphReadError({
  error,
  label,
  retry,
  focusTarget,
}: {
  error: string;
  label: string;
  retry: () => void;
  focusTarget?: RefObject<HTMLElement | null>;
}) {
  const button = useFocusOnRemoval(focusTarget);
  if (!error) return null;
  return (
    <p className="message error-message">
      {error}{" "}
      <button ref={button} type="button" className="text-link" onClick={retry}>
        {label}
      </button>
    </p>
  );
}
