// SPDX-License-Identifier: MIT
import { useEffect, useState, type ReactNode } from "react";
import type { SymbolSource } from "../../src/studio/code-graph-detail";
import { CopyId } from "./CopyId";
import { DeclarationSource } from "./DeclarationSource";
import { api } from "./api";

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
  return (
    <>
      <button
        type="button"
        className="text-link"
        aria-expanded={open}
        aria-label={`${open ? "Hide" : "Preview"} source for ${label}`}
        onClick={onToggle}
      >
        {open ? "Hide source" : "Preview"}
      </button>{" "}
      {children}
      {open && <SourcePreview key={id} id={id} onOpenCode={onOpenCode} />}
    </>
  );
}

/** Mounted only for the open result, keyed by symbol id. */
function SourcePreview({
  id,
  onOpenCode,
}: {
  id: string;
  onOpenCode: OpenCode | undefined;
}) {
  const [source, setSource] = useState<SymbolSource>();
  const [error, setError] = useState("");
  useEffect(() => {
    const request = new AbortController();
    api(
      "code-graph/source?id=" + encodeURIComponent(id),
      undefined,
      request.signal,
    )
      .then((value) => {
        if (request.signal.aborted) return;
        const excerpt = value as SymbolSource | null;
        if (excerpt?.id === id && excerpt.text) setSource(excerpt);
        else setError("No source is available in the current index.");
      })
      .catch((e: unknown) => {
        if (!request.signal.aborted)
          setError(e instanceof Error ? e.message : String(e));
      });
    return () => request.abort();
  }, [id]);
  if (error) return <p role="alert">{error}</p>;
  if (!source) return <p role="status">Loading source…</p>;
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
      </div>
      <DeclarationSource source={source} />
    </div>
  );
}
