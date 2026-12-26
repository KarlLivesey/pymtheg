// SPDX-License-Identifier: MIT
// Whether comparing an edited file in every program that loads it, and
// analysing the files that see it, is less work than analysing the whole
// project. All of it is worked out from the source, which the graph knows:
// counted, never timed, so the same edit goes the same way on every machine
// that runs a full analysis in as many processes.
import type { GraphFile } from "../../types.js";

// In thousand million instructions, measured in December 2026 on
// react-hook-form, vite and astro (own source per program: 0.27, 1.49 and 2.65
// million characters; one comparison: 0.6, 2.2 and 3.2). What a program loads
// of packages comes on top, on both sides: the whole way builds it too, but in
// several processes at once (`quickerWhole`).
/** Building a program before and after the edit, and describing the file in
 * both: for each program, */
const COMPARISON = 0.32;
/** and for each million characters of the project's own source it loads. */
const COMPARISON_PER_MILLION = 1.26;
/** Describing types, for each million that the compiler makes for it by
 * putting arguments in (`getInstantiationCount`): 10 to 40, by their kind. */
const DESCRIBING_PER_MILLION = 30;
/** No description is worth more of them. The most that one of 7,488 files of
 * redux-toolkit, react-hook-form, trpc, vite and astro takes is 630,384; those
 * that need more had no end at two million either. */
const MOST_INSTANTIATIONS = 700_000;
/** Analysing everything, for each million characters of the project: the least
 * of what react-hook-form, vite, trpc and astro took (79 to 180). */
const WHOLE_PER_MILLION = 75;
/** The comparisons may take this part of it: that each of their processes
 * (scoped-workers.ts) reads the sources again comes on top. */
const PART = 1 / 2;
/** Building one program, for each million characters it loads of packages
 * (trpc: 48 programs of 12 million on average took 230). */
const PACKAGES_PER_MILLION = 0.45;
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
/** What analysing files of so many characters costs at least. */
export const analysing = (characters: number) =>
  (WHOLE_PER_MILLION * characters) / 1e6;
/** What an edit may cost where analysing everything costs so much. */
export const worthUpTo = (everything: number) =>
  Math.max(LITTLE, PART * everything);
/** How much the compiler may make for one description of the edited file, two
 * in each of so many programs: together no more than analysing everything
 * costs. */
export const describable = (everything: number, programs: number) =>
  Math.min(
    MOST_INSTANTIATIONS,
    ((Math.max(LITTLE, everything) / DESCRIBING_PER_MILLION) * 1e6) /
      (2 * programs),
  );
/** How much more work analysing everything may be where it is done sooner. */
const MORE_WORK = 1.25;
/** Whether analysing everything is done sooner, for hardly more work: files of
 * so many characters are analysed again here, in so many programs, one after
 * another, while others compare the edit in those that load it. Each program
 * loads so much of packages, as far as the first one tells. In several
 * processes at once, everything is so many times `faster`. */
export function quickerWhole(
  packages: number,
  everything: number,
  again: { characters: number; programs: number },
  compared: { cost: number; programs: number },
  whole: { programs: number; faster: number },
): boolean {
  const program = (PACKAGES_PER_MILLION * packages) / 1e6;
  const here = analysing(again.characters) + program * again.programs;
  const elsewhere = compared.cost + program * compared.programs;
  const all = everything + program * whole.programs;
  return (
    here > LITTLE &&
    whole.faster * here + elsewhere > all &&
    all <= MORE_WORK * (here + elsewhere)
  );
}
