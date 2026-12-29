// SPDX-License-Identifier: MIT
import type { Finding } from "../../src/shared/identity";
import { Segmented } from "./ui/Segmented";

export function selectFindings(
  rows: Finding[],
  severity: string,
  file: string | null,
) {
  if (severity === "all" && file === null) return rows;
  return rows.filter(
    (d) =>
      (severity === "all" ||
        (d.severity === "error") === (severity === "error")) &&
      (file === null || d.span.file === file),
  );
}

const counted = (title: string, n: number) =>
  `${title} ${n.toLocaleString("en")}`;

export function FindingSeverityFilter({
  counts: { faults, looks },
  value,
  onChange,
}: {
  /** How many rows there are of each in the whole list. */
  counts: { faults: number; looks: number };
  value: string;
  onChange: (severity: string) => void;
}) {
  return (
    <Segmented
      label="Finding severity"
      options={[
        ["all", counted("All", faults + looks)],
        ["error", counted("Faults", faults)],
        ["look", counted("Worth a look", looks)],
      ]}
      value={value}
      onChange={onChange}
    />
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
