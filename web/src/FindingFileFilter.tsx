// SPDX-License-Identifier: MIT
import type { Finding } from "../../src/shared/identity";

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
