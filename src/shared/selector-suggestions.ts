// SPDX-License-Identifier: MIT
/** A missing symbol ID or source position has no name to suggest from. */
export function canSuggestSelector(input: string): boolean {
  return !/^symbol:/.test(input) && !/:\d+(?::\d+)?$/.test(input);
}
