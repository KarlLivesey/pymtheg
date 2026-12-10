// SPDX-License-Identifier: MIT
/** The warning an answer cut at a bound carries: on the whole answer
 * (commands-response.ts), or on one input answered alone among several
 * (code-links-select.ts). Kept apart so that one needs no graph command. */
export const queryBoundWarning = {
  code: "query-bound",
  incomplete: true,
  message:
    "Result reached a reported depth or result/node bound; omitted facts may exist.",
  files: [] as string[],
};
