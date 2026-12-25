// SPDX-License-Identifier: MIT
export const unbuiltEntryAssumption = "ts-unbuilt-entry-is-compiler-emit";
export const unbuiltEntryAssumptionText =
  "The package's build leaves, at this entry path, declarations whose exports are those the TypeScript compiler would emit for the mapped source file.";
export const statedEntryAssumption = "ts-unbuilt-entry-is-stated-by-build";
export const statedEntryAssumptionText =
  "The source of the package's entry is taken from a build config that names both files.";
/** What a link that comes through an entry that is not built rests on. */
export const entryAssumptions = [
  unbuiltEntryAssumption,
  statedEntryAssumption,
] as const;
