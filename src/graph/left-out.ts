// SPDX-License-Identifier: MIT
/** Files read in part on purpose: `remark` is what each of them says. */
export interface LeftOut {
  files: number;
  remark: string;
}

/** SQL for what a file's diagnostics, as JSON text, say is left out of it.
 * Only those that say so are decoded. */
export const leftOutOf = (diagnostics: string): string =>
  `CASE WHEN instr(${diagnostics},'"leftOut":true') THEN
     (SELECT json_extract(value,'$.message') FROM json_each(${diagnostics})
      WHERE json_extract(value,'$.leftOut')) END`;

/** The languages that leave anything out (typescript/minified.ts). */
export const leavesOut = (module: string): boolean => module === "typescript";

/** The one line that an answer says it in. */
export const leftOutLine = ({ files, remark }: LeftOut): string =>
  `${files} ${files === 1 ? "file has" : "files have"} ${remark}.`;
