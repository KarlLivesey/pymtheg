// SPDX-License-Identifier: MIT
import { useLayoutEffect, useRef, useState } from "react";

/** Key this control by ID so a late copy result stays with its original row. */
export function CopyId({
  id,
  label,
  accessibleName,
  manualLabel = "Copy manually",
}: {
  id: string;
  label: string;
  accessibleName?: string;
  manualLabel?: string;
}) {
  const button = useRef<HTMLButtonElement>(null);
  const manual = useRef<HTMLInputElement>(null);
  const latest = useRef(0);
  const [result, setResult] = useState<
    { mode: "copied"; attempt: number } | { mode: "manual" }
  >();
  // Each failed attempt can select the ID, unless the user has moved on
  // while the browser was asking for clipboard access.
  useLayoutEffect(() => {
    if (result?.mode === "manual" && document.activeElement === button.current)
      manual.current?.focus();
  }, [result]);
  async function copy() {
    // A second attempt can finish while the first still awaits permission.
    const attempt = ++latest.current;
    try {
      await navigator.clipboard.writeText(id);
      if (attempt === latest.current) setResult({ mode: "copied", attempt });
    } catch {
      if (attempt === latest.current) setResult({ mode: "manual" });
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
      <span className="sr-only" aria-live="polite">
        {result?.mode === "copied" && (
          <span key={result.attempt}>Copied to clipboard</span>
        )}
      </span>
      {result?.mode === "manual" && (
        <label>
          {manualLabel}{" "}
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
