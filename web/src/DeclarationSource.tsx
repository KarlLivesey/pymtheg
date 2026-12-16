// SPDX-License-Identifier: MIT
import type { SymbolSource } from "../../src/studio/code-graph-detail";
import { CopyId, CopyText } from "./CopyId";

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
  const lines = source.text.split("\n");
  return (
    <section aria-label="Source">
      <h3>
        Source · lines {source.line}–{source.line + lines.length - 1}
      </h3>
      {source.text && (
        <CopyText
          key={source.id}
          text={source.text}
          multiline
          label={
            source.truncated
              ? `Copy excerpt (first ${lines.length} lines)`
              : "Copy excerpt"
          }
          manualLabel="Copy excerpt manually"
        />
      )}
      <pre className="code-graph-source">
        {lines.map((line, i) => (
          <span key={i}>
            <i>{source.line + i}</i>
            {line + "\n"}
          </span>
        ))}
      </pre>
      {source.truncated && (
        <p className="muted">Declaration continues to line {source.endLine}.</p>
      )}
    </section>
  );
}
