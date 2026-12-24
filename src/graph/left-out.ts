// SPDX-License-Identifier: MIT
/** Files read in part on purpose: `remark` is what each of them says. */
export interface LeftOut {
  files: number;
  remark: string;
}

/** The languages that leave anything out (typescript/minified.ts). */
export const leavesOut = (module: string): boolean => module === "typescript";

/** The one line that an answer says it in. */
export const leftOutLine = ({ files, remark }: LeftOut): string =>
  `${files} ${files === 1 ? "file has" : "files have"} ${remark}.`;
