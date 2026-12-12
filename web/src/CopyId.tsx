// SPDX-License-Identifier: MIT
import { useState } from "react";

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
  const [result, setResult] = useState<"copied" | "manual" | null>(null);
  async function copy() {
    try {
      await navigator.clipboard.writeText(id);
      setResult("copied");
    } catch {
      setResult("manual");
    }
  }
  return (
    <>
      <button
        type="button"
        className="text-link"
        title={id}
        aria-label={accessibleName ?? label}
        onClick={() => void copy()}
        onBlur={() => {
          if (result === "copied") setResult(null);
        }}
      >
        {result === "copied" ? "Copied" : label}
      </button>
      {result === "manual" && (
        <label>
          Copy manually{" "}
          <input
            readOnly
            value={id}
            onFocus={(event) => event.currentTarget.select()}
          />
        </label>
      )}
    </>
  );
}
