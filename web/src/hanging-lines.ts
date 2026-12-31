// SPDX-License-Identifier: MIT
// A line too long for the editor goes on below itself further in than it
// began, so that its rest is not read as a line of its own.
import { RangeSetBuilder } from "@codemirror/state";
import {
  Decoration,
  ViewPlugin,
  type DecorationSet,
  type EditorView,
} from "@codemirror/view";

/** In columns: how much further in, and the most in a narrow editor. */
const further = 4,
  most = 12;

/** Every line that is drawn says how far in its rest stands. */
function hangs({ state, visibleRanges }: EditorView): DecorationSet {
  const marks = new RangeSetBuilder<Decoration>();
  for (const { from, to } of visibleRanges)
    for (let at = from; at <= to; ) {
      const line = state.doc.lineAt(at);
      const before = /^\s*/.exec(line.text)![0];
      // Where a tab ends is measured from the edge that is moved here.
      if (!before.includes("\t"))
        marks.add(
          line.from,
          line.from,
          Decoration.line({
            attributes: {
              style: `--hang: ${Math.min(before.length + further, most)}ch`,
            },
          }),
        );
      at = line.to + 1;
    }
  return marks.finish();
}

export const hangingLines = ViewPlugin.define(
  (view) => ({
    marks: hangs(view),
    update(update) {
      if (update.docChanged || update.viewportChanged)
        this.marks = hangs(update.view);
    },
  }),
  { decorations: (plugin) => plugin.marks },
);
