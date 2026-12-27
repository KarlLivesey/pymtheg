// SPDX-License-Identifier: MIT
import {
  useEffect,
  useMemo,
  useRef,
  type ReactNode,
  type RefObject,
} from "react";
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
  name,
  open,
  onToggle,
  onSource,
  fallback,
  onOpenCode,
  children,
}: {
  id: string;
  /** A fresh comparison can show the same declaration with changed code. */
  refresh?: string | object;
  label: string;
  /** What is pressed to see it; without it, a word. */
  name?: string;
  open: boolean;
  onToggle: () => void;
  /** Told which source the preview shows (its digest), "" for none. */
  onSource?: (digest: string) => void;
  /** Takes the focus when the row is gone. */
  fallback?: RefObject<HTMLElement | null>;
  /** Existing links already offer this action beside the preview button. */
  onOpenCode?: OpenCode;
  children?: ReactNode;
}) {
  const button = useRef<HTMLElement>(null);
  const leaving = useFocusOnRemoval(fallback, button);
  // The button goes before the preview when both do.
  const toggle = useMemo(
    () => ({
      get current() {
        return button.current ?? fallback?.current ?? null;
      },
    }),
    [fallback],
  );
  return (
    <>
      <button
        ref={leaving}
        type="button"
        className={name ? "text-link opens link-name" : "text-link"}
        aria-expanded={open}
        aria-label={`${open ? "Hide" : "Preview"} source for ${label}`}
        onClick={onToggle}
      >
        {name ?? (open ? "Hide source" : "Preview")}
      </button>{" "}
      {children}
      {open && (
        <SourcePreview
          key={id}
          id={id}
          refresh={refresh}
          onSource={onSource}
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
  onSource,
  onOpenCode,
  toggle,
}: {
  id: string;
  refresh: string | object;
  onSource: ((digest: string) => void) | undefined;
  onOpenCode: OpenCode | undefined;
  toggle: RefObject<HTMLElement | null>;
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
  const digest = (!error && source?.digest) || "";
  useEffect(() => {
    onSource?.(digest);
    return () => onSource?.("");
  }, [onSource, digest]);
  if (!error && source === undefined)
    return <p role="status">Loading source…</p>;
  if (error || source?.id !== id || !source.text)
    return (
      <div key="error" role="alert">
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
  // A key of its own: the error in the same element would take the focused
  // button away before the focus is moved.
  return (
    <div key="source" ref={leaving}>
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
