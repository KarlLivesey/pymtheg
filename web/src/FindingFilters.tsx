// SPDX-License-Identifier: MIT
import type { Finding } from "../../src/shared/identity";

export function selectFindings(
  rows: Finding[],
  severity: string,
  file: string | null,
) {
  if (severity === "all" && file === null) return rows;
  return rows.filter(
    (d) =>
      (severity === "all" || d.severity === severity) &&
      (file === null || d.span.file === file),
  );
}

const filters = {
  all: "All",
  error: "Errors",
  warning: "Review",
  info: "Info",
};

export function FindingSeverityFilter({
  value,
  onChange,
}: {
  value: string;
  onChange: (severity: string) => void;
}) {
  return (
    <div className="segments" role="group" aria-label="Finding severity">
      {Object.entries(filters).map(([severity, label]) => (
        <button
          key={severity}
          className={value === severity ? "active" : ""}
          aria-pressed={value === severity}
          onClick={() => onChange(severity)}
        >
          {label}
        </button>
      ))}
    </div>
  );
}

export function multipleFindingFiles(rows: Finding[], other: Finding[] = []) {
  const first = (rows[0] ?? other[0])?.span.file;
  const differs = ({ span }: Finding) => span.file !== first;
  return rows.some(differs) || other.some(differs);
}

export function startsFindingFile(rows: Finding[], i: number, start: number) {
  return i === start || rows[i - 1]?.span.file !== rows[i]!.span.file;
}

export function FindingFileFilter({
  path,
  onClear,
}: {
  path: string;
  onClear: () => void;
}) {
  return (
    <div className="comparison-file">
      <strong>{path}</strong>
      <button className="text-link" onClick={onClear}>
        Clear file filter
      </button>
    </div>
  );
}
