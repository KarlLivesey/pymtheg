// SPDX-License-Identifier: MIT
import type { SymbolSource } from "../../src/studio/code-graph-detail";
import { CopyId } from "./CopyId";

export function CopyLocation({ source }: { source: SymbolSource }) {
  const location = `${source.file}:${source.line}`;
  return (
    <CopyId
      key={`${source.id}:${location}`}
      id={location}
      label="Copy location"
      accessibleName={`Copy location (${location})`}
      manualLabel="Copy location manually"
    />
  );
}

/** The same numbered excerpt in the graph and when choosing code to link. */
export function DeclarationSource({ source }: { source: SymbolSource }) {
  return (
    <section aria-label="Source">
      <h3>
        Source · lines {source.line}–{source.endLine}
      </h3>
      <pre className="code-graph-source">
        {source.text.split("\n").map((line, i) => (
          <span key={i}>
            <i>{source.line + i}</i>
            {line + "\n"}
          </span>
        ))}
      </pre>
      {source.truncated && (
        <p className="muted">Showing the first 400 lines.</p>
      )}
    </section>
  );
}
