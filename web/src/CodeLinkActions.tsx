// SPDX-License-Identifier: MIT
import { useRef, type ReactNode, type RefObject } from "react";
import type { SymbolSource } from "../../src/studio/code-graph-detail";
import { CopyId } from "./CopyId";
import { CopyLocation, DeclarationSource } from "./DeclarationSource";
import { GraphReadError } from "./GraphReadError";
import { useFocusOnRemoval } from "./useFocusOnRemoval";
import { usePanelRead } from "./usePanelRead";

export type OpenCode = (
  file: string,
  id: string,
  opener: HTMLButtonElement,
) => void;

/** Preview the indexed declaration without applying the link. */
export function CodeLinkActions({
  id,
  refresh = id,
  label,
  open,
  onToggle,
  onOpenCode,
  children,
}: {
  id: string;
  /** A fresh comparison can show the same declaration with changed code. */
  refresh?: string | object;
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
          refresh={refresh}
          onOpenCode={onOpenCode}
          toggle={toggle}
        />
      )}
    </>
  );
}

/** Mounted only for the open result, keyed by symbol id. */
function SourcePreview({
  id,
  refresh,
  onOpenCode,
  toggle,
}: {
  id: string;
  refresh: string | object;
  onOpenCode: OpenCode | undefined;
  toggle: RefObject<HTMLButtonElement | null>;
}) {
  const leaving = useFocusOnRemoval(toggle);
  // The source shown stays, with the focus in it, while it is read again.
  const {
    data,
    previous: source = data,
    error,
    retry,
  } = usePanelRead<SymbolSource | null>(
    "code-graph/source?id=" + encodeURIComponent(id),
    refresh,
  );
  if (!error && source === undefined)
    return <p role="status">Loading source…</p>;
  if (error || source?.id !== id || !source.text)
    return (
      <div role="alert">
        <GraphReadError
          error={error || "No source is available in the current index."}
          label="Retry preview"
          focusTarget={toggle}
          retry={() => {
            toggle.current?.focus();
            retry();
          }}
        />
      </div>
    );
  return (
    <div ref={leaving}>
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
