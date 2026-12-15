// SPDX-License-Identifier: MIT
import { useMemo, useState } from "react";
import { firstLineDifference } from "../../src/shared/lines";

export function LinePreview({
  path,
  previous,
  current,
  previousLabel = "Previous",
  currentLabel = "Current",
  onEdit,
}: {
  path: string;
  previous: string;
  current: string;
  previousLabel?: string;
  currentLabel?: string;
  onEdit?: ((offset: number) => void) | undefined;
}) {
  const [open, setOpen] = useState(false);
  const preview = useMemo(
    () =>
      open &&
      previewLines(previous, current, previousLabel, currentLabel, onEdit),
    [open, previous, current, previousLabel, currentLabel, onEdit],
  );
  return (
    <details
      className="line-preview"
      onToggle={(event) => setOpen(event.currentTarget.open)}
    >
      <summary aria-label={`First differing line in ${path}`}>
        First differing line
      </summary>
      {preview}
    </details>
  );
}

function characterAt(text: string, offset: number) {
  const point = text.codePointAt(offset);
  if (point === undefined) return "end of line";
  const character = String.fromCodePoint(point);
  if (character === " ") return "space";
  if (character === "\t") return "tab";
  if (character === "\u00a0") return "non-breaking space";
  if (/\s/u.test(character))
    return "U+" + point.toString(16).toUpperCase().padStart(4, "0");
  return `“${character}”`;
}

function previewLines(
  previous: string,
  current: string,
  previousLabel: string,
  currentLabel: string,
  onEdit?: (offset: number) => void,
) {
  const difference = firstLineDifference(previous, current);
  if (!difference)
    return <p>Recorded lines match when LF and CRLF are treated alike.</p>;
  const { line, before, after } = difference;
  const left = before && previous.slice(before.start, before.end);
  const right = after && current.slice(after.start, after.end);

  // Keep the edit visible even on a very long line.
  let common = 0;
  const width = 240;
  let whitespace;
  if (left !== undefined && right !== undefined) {
    while (common < left.length && left[common] === right[common]) common++;
    // Two different characters can share the first half of a surrogate pair.
    if ((right.codePointAt(common - 1) ?? 0) > 0xffff) common--;
    if (/\s/u.test(left.charAt(common)) || /\s/u.test(right.charAt(common)))
      whitespace = `Column ${common + 1} changed from ${characterAt(left, common)} to ${characterAt(right, common)}.`;
  }
  const offset =
    Math.max(left?.length ?? 0, right?.length ?? 0) > width
      ? Math.max(0, common - 80)
      : 0;

  function row(side: string, text: string | undefined) {
    if (text === undefined) return <div>{side} · End of file</div>;
    const label = `${side} · Line ${line}`;
    if (!text) return <div>{label} · Empty line</div>;
    // Don't split a surrogate pair at either edge of the excerpt.
    const boundary = (index: number) =>
      (text.codePointAt(index - 1) ?? 0) > 0xffff ? index - 1 : index;
    const start = boundary(offset);
    const end = boundary(Math.min(text.length, start + width));
    return (
      <div>
        {label}
        <pre>
          {start > 0 && "…"}
          {text.slice(start, end)}
          {end < text.length && "…"}
        </pre>
      </div>
    );
  }
  return (
    <>
      {whitespace && <p>{whitespace}</p>}
      {row(previousLabel, left)}
      {row(currentLabel, right)}
      {onEdit && (
        <button
          className="button secondary"
          onClick={() => onEdit(after ? after.start + common : current.length)}
        >
          Keep and edit here
        </button>
      )}
    </>
  );
}
