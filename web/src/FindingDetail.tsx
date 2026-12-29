// SPDX-License-Identifier: MIT
// What an open row of the findings says: why it is so, what to do about it, and
// where; what that rests on is folded.
import { useRef, type ReactNode } from "react";
import type {
  ExplainedFinding,
  SourceLocation,
} from "../../src/reporting/explain";
import { linesAround } from "../../src/shared/lines";
import type { Finding } from "../../src/shared/finding";
import type { Span } from "../../src/shared/identity";
import { useAnalysisPage } from "./AnalysisList";
import { basename } from "./app-helpers";
import { CopyText } from "./CopyId";
import { NumberedSource } from "./DeclarationSource";

const place = ({ file, line, column, start }: SourceLocation) =>
  line === null
    ? `${basename(file)} · offset ${start} · source unavailable`
    : `${basename(file)}:${line}:${column}`;

export function FindingDetail({
  finding: found,
  isElsewhere,
  explain,
  text,
  actions,
  onJump,
}: {
  finding: Finding;
  /** In another file than the one in the editor. */
  isElsewhere: boolean;
  explain: (finding: Finding) => ExplainedFinding;
  /** Its file, where that is not seen beside it. */
  text: string | undefined;
  actions: ReactNode;
  onJump: (span: Span) => void;
}) {
  const related = useRef<HTMLDivElement>(null);
  const { page, pager, start } = useAnalysisPage({
    label: "Related declarations",
    rows: found.related,
    pageSize: 10,
    onMove: () => related.current?.scrollIntoView({ block: "start" }),
  });
  // Only resolve source locations and excerpts for this page.
  const finding = explain({ ...found, related: page });
  const { location, path } = finding;
  const around =
    text === undefined ? undefined : linesAround(text, found.span.start);
  return (
    <div className="finding-detail">
      {/* Where the title is made of what it is about, the message says the
          same in the checker's words: it stands with the details. */}
      {!finding.about && finding.message !== finding.title && (
        <p>{finding.message}</p>
      )}
      <p className="muted">{finding.why}</p>
      <p>{finding.nextStep}</p>
      {around && (
        <NumberedSource
          lines={around.lines}
          firstLine={around.first}
          highlight={around.line}
        />
      )}
      <div className="finding-actions">
        {location.line !== null && (
          <button className="text-link" onClick={() => onJump(found.span)}>
            Go to {isElsewhere && `${basename(location.file)}, `}line{" "}
            {location.line}
          </button>
        )}
        {actions}
        <CopyText
          text={`${place(location)} ${finding.code} ${finding.message}`}
          label="Copy for an agent"
        />
      </div>
      <details className="finding-details">
        <summary>Evidence</summary>
        {finding.relatedLocations.length > 0 && (
          <div ref={related} className="evidence-items">
            <h4>Related declarations</h4>
            {pager}
            <ul>
              {finding.relatedLocations.map((s, i) => (
                <li key={start + i}>
                  {s.line === null ? (
                    place(s)
                  ) : (
                    <button className="text-link" onClick={() => onJump(s)}>
                      {place(s)} ↗
                    </button>
                  )}
                  {s.excerpt && s.line !== null && (
                    <NumberedSource lines={[s.excerpt]} firstLine={s.line} />
                  )}
                </li>
              ))}
            </ul>
          </div>
        )}
        <p>
          <code>{finding.code}</code> at {place(location)}
        </p>
        {finding.about && <p>{finding.message}</p>}
        {path.length > 1 && (
          <p>{path.map((s) => s.split("#").at(-1)).join(" → ")}</p>
        )}
        <p className="muted">{finding.evidenceNote}</p>
      </details>
    </div>
  );
}
