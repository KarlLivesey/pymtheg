// SPDX-License-Identifier: MIT
// A change of a step that needs to know the design: the server makes it.
import type {
  BlockDocument,
  BlockRange,
} from "../../../src/studio/block-document";
import type { LinePart, MachineLine } from "../../../src/editing/machine-line";
import type { BlockCards } from "../BlockEditorContext";
import { api } from "../api";

/** The text after it, or none, and `onRefused` hears why. */
export async function changed(
  { runId, file }: Pick<BlockCards["props"], "runId" | "file">,
  { text }: BlockDocument,
  { start, end }: BlockRange,
  to: { name: string } | { call: string } | { line: MachineLine },
  onRefused: (why: string, part?: LinePart) => void,
  signal?: AbortSignal,
): Promise<string | null> {
  const done = (await api(
    "step",
    { runId, file, text, start, end, ...to },
    signal,
  )) as { text: string } | { refused: string; part?: LinePart };
  if ("text" in done) return done.text;
  onRefused(done.refused, done.part);
  return null;
}
