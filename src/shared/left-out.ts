// SPDX-License-Identifier: MIT
/** What Git's ignore rules keep of the design from going along with the
 * project: all of it, by the folder they name; or only parts, or only what is
 * new in it. That something stays on this machine is certain of `all` alone. */
export type LeftOut =
  | { all: string; parts?: never }
  | { all?: never; parts: string[] };
