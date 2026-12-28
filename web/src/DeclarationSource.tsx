// SPDX-License-Identifier: MIT
import { useRef, type ReactNode } from "react";
import type { SymbolSource } from "../../src/studio/code-graph-detail";
import { CopyText } from "./CopyId";
import { SaidAtLines, SaidFlag, useSaidAt } from "./questions/SaidInCode";
import type { SaidListActions } from "./questions/SaidRows";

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
  flags,
}: {
  lines: string[];
  firstLine: number;
  highlight?: number;
  /** What stands beside a line's number. */
  flags?: ReadonlyMap<number, ReactNode> | undefined;
}) {
  return (
    // Scrolled by its keys, whoever has no wheel.
    <pre className="code-graph-source" tabIndex={0}>
      {lines.map((line, i) => (
        <span key={i}>
          <i>
            {firstLine + i}
            {flags?.get(firstLine + i)}
          </i>
          {firstLine + i === highlight ? <strong>{line}</strong> : line}
          {"\n"}
        </span>
      ))}
    </pre>
  );
}

/** The same numbered excerpt in the graph and when choosing code to link. */
export function DeclarationSource({
  source,
  saidRound,
}: {
  source: SymbolSource;
  /** With what was said of its lines: another number whenever that may be
   * more. */
  saidRound?: string;
}) {
  const lines = source.text.split("\n");
  const { here, you } = useSaidAt(
    saidRound === undefined ? undefined : source,
    saidRound ?? "",
  );
  const titles = useRef<SaidListActions>(null);
  const flags = new Map(
    here.map(({ line }) => [
      line,
      <SaidFlag
        key={line}
        rows={here.flatMap((one) => (one.line === line ? [one.row] : []))}
        onSeveral={(questions) => titles.current?.goTo(questions)}
      />,
    ]),
  );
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
      <SaidAtLines list={source.id} here={here} you={you} actions={titles} />
      <NumberedSource lines={lines} firstLine={source.line} flags={flags} />
      {source.truncated && (
        <p className="muted">Declaration continues to line {source.endLine}.</p>
      )}
    </section>
  );
}
