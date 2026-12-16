// SPDX-License-Identifier: MIT
// CodeMirror counts each CRLF as one break. Store the source position of
// each CR once and search the same breaks in either coordinate system.
export function editorOffsets(value: string) {
  const breaks: number[] = [];
  for (let i = value.indexOf("\r\n"); i >= 0; i = value.indexOf("\r\n", i + 2))
    breaks.push(i);

  function before(position: number, inEditor: boolean) {
    let low = 0,
      high = breaks.length;
    while (low < high) {
      const mid = (low + high) >>> 1;
      // Each earlier break removed one character from the editor text.
      const start = breaks[mid]! - (inEditor ? mid : 0);
      if (start < position) low = mid + 1;
      else high = mid;
    }
    return low;
  }

  return {
    source: (position: number) => position + before(position, true),
    editor: (offset: number) => offset - before(offset, false),
  };
}

export type EditorOffsets = ReturnType<typeof editorOffsets>;
