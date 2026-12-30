// SPDX-License-Identifier: MIT
// The colours of a code file's words: what is said about the code, its texts
// and the words of the language are set apart, and all else stays ink, so that
// the names of what is declared lead. What reads a language is fetched with the
// first file of it; until then, and where there is none, the text is plain.
import {
  HighlightStyle,
  LRLanguage,
  syntaxHighlighting,
} from "@codemirror/language";
import { Compartment, type Extension } from "@codemirror/state";
import type { EditorView } from "@codemirror/view";
import { tags } from "@lezer/highlight";

type LRParser = Parameters<typeof LRLanguage.define>[0]["parser"];
const javascript = async (dialect: string) =>
  (await import("@lezer/javascript")).parser.configure({ dialect });
/** By how the files of a language end. */
const parsers: readonly [RegExp, () => Promise<LRParser>][] = [
  [/\.[cm]?ts$/, () => javascript("ts")],
  [/\.tsx$/, () => javascript("ts jsx")],
  [/\.[cm]?jsx?$/, () => javascript("jsx")],
  [/\.go$/, async () => (await import("@lezer/go")).parser],
  [/\.rs$/, async () => (await import("@lezer/rust")).parser],
];

const tones = syntaxHighlighting(
  HighlightStyle.define([
    { tag: tags.comment, color: "var(--ink-2)" },
    { tag: tags.string, color: "var(--ochre)" },
    { tag: tags.keyword, color: "var(--violet)" },
  ]),
);

const colours = new Compartment();
export const textColours: Extension = colours.of([]);

/** Colours the text as a file of that name, until the signal ends it. */
export async function showColours(
  view: EditorView,
  path: string,
  signal: AbortSignal,
) {
  const load = parsers.find(([ending]) => ending.test(path))?.[1];
  // One that cannot be fetched leaves the text as it is: all of it is there.
  const parser = await load?.().catch(() => undefined);
  if (signal.aborted) return;
  view.dispatch({
    effects: colours.reconfigure(
      parser ? [LRLanguage.define({ parser }), tones] : [],
    ),
  });
}
