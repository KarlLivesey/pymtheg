// SPDX-License-Identifier: MIT
import { lineOf } from "../shared/lines.js";

// Only CRLF changes the distance between a CodeMirror position and a source
// offset. Index the position just after each such break in editor coordinates.
export function sourceOffsets(value: string) {
  const starts = [0];
  let removed = 0;
  for (
    let i = value.indexOf("\r\n");
    i >= 0;
    i = value.indexOf("\r\n", i + 2)
  ) {
    removed++;
    starts.push(i + 2 - removed);
  }
  return (position: number) => position + (lineOf(starts, position) - 1);
}
