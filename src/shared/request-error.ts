// SPDX-License-Identifier: MIT
type RefusedFor = "source-file" | "code-behind";

/** A refused request, whoever made it (a command, an MCP tool, Studio), with
 * the HTTP status that says why; Studio's server answers with it. */
export class RequestError extends Error {
  /** The file it is about is not there: when that was seen. */
  readonly goneAt: number | undefined;
  /** Of a 409: a source file was changed on disk since it was read, or the
   * code has to be read again before. */
  readonly conflict: RefusedFor | undefined;
  /** Of a 404: the ID that more than one was given, and none has alone. */
  readonly several: string | undefined;
  constructor(
    readonly status: number,
    message: string,
    more: {
      goneAt?: number | undefined;
      conflict?: RefusedFor;
      several?: string;
      cause?: unknown;
    } = {},
  ) {
    super(message, more);
    this.goneAt = more.goneAt;
    this.conflict = more.conflict;
    this.several = more.several;
  }
}
