// SPDX-License-Identifier: MIT
import { useLayoutEffect, useRef, useState } from "react";

/** Key this control by ID so a late copy result stays with its original row. */
export function CopyId({
  id,
  label,
  accessibleName,
}: {
  id: string;
  label: string;
  accessibleName?: string;
}) {
  const button = useRef<HTMLButtonElement>(null);
  const manual = useRef<HTMLInputElement>(null);
  const [result, setResult] = useState<{ mode: "copied" | "manual" }>();
  // Each failed attempt can select the ID, unless the user has moved on
  // while the browser was asking for clipboard access.
  useLayoutEffect(() => {
    if (result?.mode === "manual" && document.activeElement === button.current)
      manual.current?.focus();
  }, [result]);
  async function copy() {
    try {
      await navigator.clipboard.writeText(id);
      setResult({ mode: "copied" });
    } catch {
      setResult({ mode: "manual" });
    }
  }
  return (
    <>
      <button
        ref={button}
        type="button"
        className="text-link"
        title={id}
        aria-label={accessibleName ?? label}
        onClick={() => void copy()}
        onBlur={() => {
          if (result?.mode === "copied") setResult(undefined);
        }}
      >
        {result?.mode === "copied" ? "Copied" : label}
      </button>
      {result?.mode === "manual" && (
        <label>
          Copy manually{" "}
          <input
            ref={manual}
            readOnly
            value={id}
            onFocus={(event) => event.currentTarget.select()}
          />
        </label>
      )}
    </>
  );
}
