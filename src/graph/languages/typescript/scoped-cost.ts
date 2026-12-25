// SPDX-License-Identifier: MIT
// Whether comparing an edited file in every program that loads it, and
// analysing the files that see it, is less work than analysing the whole
// project. All of it is worked out from the source, which the graph knows:
// counted, never timed, so the same edit goes the same way on every machine.
import type { GraphFile } from "../../types.js";

// In thousand million instructions, measured in December 2026 on
// react-hook-form, vite and astro (own source per program: 0.27, 1.49 and 2.65
// million characters; one comparison: 0.6, 2.2 and 3.2). What a program loads
// of packages comes on top, on both sides: the whole way builds it too.
/** Building a program before and after the edit, and describing the file in
 * both: for each program, */
const COMPARISON = 0.32;
/** and for each million characters of the project's own source it loads. */
const COMPARISON_PER_MILLION = 1.26;
/** Working out and describing types, for each million characters that come out,
 * at least (0.7 to 1.1 in react-hook-form): known once the first program is
 * compared, and much alike in the others. */
const DESCRIBING_PER_MILLION = 0.7;
/** Analysing everything, for each million characters of the project: the least
 * of what react-hook-form, vite, trpc and astro took (79 to 180). */
const WHOLE_PER_MILLION = 75;
/** The comparisons may take this part of it: they run in one process, the
 * analysis in several, so on a machine with many processors more of them
 * would be less work and yet take longer. */
const PART = 1 / 2;
/** Less than this is always worth it: any index takes some twenty. */
const LITTLE = 5;

/** The characters of the project's own source that each of these programs
 * loads, by its name. */
export function loadedCharacters(
  files: readonly GraphFile[],
  programs: readonly string[],
): Map<string, number> {
  const loaded = new Map(programs.map((name) => [name, 0]));
  for (const { text, result } of files) {
    const { loadedBy = [] } = (result.data ?? {}) as { loadedBy?: string[] };
    for (const name of loadedBy) {
      const characters = loaded.get(name);
      if (characters !== undefined) loaded.set(name, characters + text.length);
    }
  }
  return loaded;
}

/** What comparing the edited file costs in programs that load so much. */
export function comparing(loaded: Iterable<number>): number {
  let cost = 0;
  for (const characters of loaded)
    cost += COMPARISON + (COMPARISON_PER_MILLION * characters) / 1e6;
  return cost;
}
/** What describing this much in each of so many programs adds. */
export const describing = (characters: number, programs: number) =>
  (DESCRIBING_PER_MILLION * characters * programs) / 1e6;
/** What analysing files of so many characters costs at least. */
export const analysing = (characters: number) =>
  (WHOLE_PER_MILLION * characters) / 1e6;
/** What an edit may cost where analysing everything costs so much. */
export const worthUpTo = (everything: number) =>
  Math.max(LITTLE, PART * everything);
