// SPDX-License-Identifier: MIT
/** The words of a text that can be names in code, each once. */
export const wordsOf = (text: string): string[] => [
  ...new Set(text.match(/[\p{ID_Start}$_][\p{ID_Continue}$]*/gu)),
];
