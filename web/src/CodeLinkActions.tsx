// SPDX-License-Identifier: MIT
import { useRef, type ReactNode } from "react";
import type { SymbolSource } from "../../src/studio/code-graph-detail";
import { CopyId } from "./CopyId";
import { CopyLocation, DeclarationSource } from "./DeclarationSource";
import { GraphReadError } from "./GraphReadError";
import { usePanelRead } from "./usePanelRead";

export type OpenCode = (
  file: string,
  id: string,
  opener: HTMLButtonElement,
) => void;

/** Preview the indexed declaration without applying the link. */
export function CodeLinkActions({
  id,
  label,
  open,
  onToggle,
  onOpenCode,
  children,
}: {
  id: string;
  label: string;
  open: boolean;
  onToggle: () => void;
  /** Existing links already offer this action beside the preview button. */
  onOpenCode?: OpenCode;
  children?: ReactNode;
}) {
  const toggle = useRef<HTMLButtonElement>(null);
  return (
    <>
      <button
        ref={toggle}
        type="button"
        className="text-link"
        aria-expanded={open}
        aria-label={`${open ? "Hide" : "Preview"} source for ${label}`}
        onClick={onToggle}
      >
        {open ? "Hide source" : "Preview"}
      </button>{" "}
      {children}
      {open && (
        <SourcePreview
          key={id}
          id={id}
          onOpenCode={onOpenCode}
          focusToggle={() => toggle.current?.focus()}
        />
      )}
    </>
  );
}

/** Mounted only for the open result, keyed by symbol id. */
function SourcePreview({
  id,
  onOpenCode,
  focusToggle,
}: {
  id: string;
  onOpenCode: OpenCode | undefined;
  focusToggle: () => void;
}) {
  const {
    data: source,
    error,
    retry,
  } = usePanelRead<SymbolSource | null>(
    "code-graph/source?id=" + encodeURIComponent(id),
    id,
  );
  if (!error && source === undefined)
    return <p role="status">Loading source…</p>;
  if (error || source?.id !== id || !source.text)
    return (
      <div role="alert">
        <GraphReadError
          error={error || "No source is available in the current index."}
          label="Retry preview"
          retry={() => {
            focusToggle();
            retry();
          }}
        />
      </div>
    );
  return (
    <div>
      <div className="code-graph-actions">
        {onOpenCode && (
          <button
            type="button"
            className="text-link"
            aria-label={`Open in code graph (${source.file}:${source.line})`}
            onClick={(e) => onOpenCode(source.file, source.id, e.currentTarget)}
          >
            Open in code graph
          </button>
        )}
        <CopyId
          id={source.id}
          label="Copy selector"
          accessibleName={`Copy selector (${source.file}:${source.line})`}
        />
        <CopyLocation source={source} />
      </div>
      <DeclarationSource source={source} />
    </div>
  );
}
