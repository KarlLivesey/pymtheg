// SPDX-License-Identifier: MIT
import type { SymbolSource } from "../../src/studio/code-graph-detail";
import { CopyText } from "./CopyId";

export function CopyLocation({
  source,
}: {
  source: { file: string; line: number; id?: string };
}) {
  const location = `${source.file}:${source.line}`;
  return (
    <CopyText
      // A declaration that moves keeps its button, and the focus on it.
      key={source.id ?? location}
      text={location}
      label="Copy location"
      accessibleName={`Copy location (${location})`}
      manualLabel="Copy location manually"
    />
  );
}

export function NumberedSource({
  lines,
  firstLine,
  highlight,
}: {
  lines: string[];
  firstLine: number;
  highlight?: number;
}) {
  return (
    // Scrolled by its keys, whoever has no wheel.
    <pre className="code-graph-source" tabIndex={0}>
      {lines.map((line, i) => (
        <span key={i}>
          <i>{firstLine + i}</i>
          {firstLine + i === highlight ? <strong>{line}</strong> : line}
          {"\n"}
        </span>
      ))}
    </pre>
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
      <NumberedSource lines={lines} firstLine={source.line} />
      {source.truncated && (
        <p className="muted">Declaration continues to line {source.endLine}.</p>
      )}
    </section>
  );
}
