// SPDX-License-Identifier: MIT
import { useLayoutEffect, useRef, useState } from "react";

type CopyLabels = {
  label: string;
  accessibleName?: string;
  manualLabel?: string;
};

export function CopyId({ id, ...labels }: CopyLabels & { id: string }) {
  return <CopyText key={id} text={id} {...labels} />;
}

/** Key by the source so a late copy result stays with its original row. */
export function CopyText({
  text,
  label,
  accessibleName,
  manualLabel = "Copy manually",
  multiline = false,
  className = "text-link",
  onCopied,
}: CopyLabels & {
  text: string;
  multiline?: boolean;
  /** The look of its button. */
  className?: string;
  /** It was taken along, or stands there to be. */
  onCopied?: (() => void) | undefined;
}) {
  const button = useRef<HTMLButtonElement>(null);
  const manual = useRef<HTMLInputElement>(null);
  const excerpt = useRef<HTMLTextAreaElement>(null);
  const latest = useRef(0);
  const [answered, setResult] = useState<
    { text: string } & (
      | { mode: "copied"; attempt: number }
      | { mode: "manual" }
    )
  >();
  // An answer about a text that has changed since says nothing of this one.
  const result = answered?.text === text ? answered : undefined;
  // Each failed attempt can select the text, unless the user has moved on
  // while the browser was asking for clipboard access.
  useLayoutEffect(() => {
    if (result?.mode === "manual" && document.activeElement === button.current)
      (excerpt.current ?? manual.current)?.focus();
  }, [result]);
  async function copy() {
    // A second attempt can finish while the first still awaits permission.
    const attempt = ++latest.current;
    try {
      await navigator.clipboard.writeText(text);
      if (attempt === latest.current)
        setResult({ text, mode: "copied", attempt });
    } catch {
      if (attempt === latest.current) setResult({ text, mode: "manual" });
    }
    onCopied?.();
  }
  return (
    <>
      <button
        ref={button}
        type="button"
        className={className}
        title={multiline ? undefined : text}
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
          {multiline ? (
            <textarea
              ref={excerpt}
              className="copy-excerpt"
              readOnly
              rows={4}
              value={text}
              onFocus={(event) => event.currentTarget.select()}
            />
          ) : (
            <input
              ref={manual}
              readOnly
              value={text}
              onFocus={(event) => event.currentTarget.select()}
            />
          )}
        </label>
      )}
    </>
  );
}
