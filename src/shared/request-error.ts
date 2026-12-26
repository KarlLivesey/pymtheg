// SPDX-License-Identifier: MIT
/** A refused request, whoever made it (a command, an MCP tool, Studio), with
 * the HTTP status that says why; Studio's server answers with it. */
export class RequestError extends Error {
  constructor(
    readonly status: number,
    message: string,
    /** The file it is about is not there: when that was seen. */
    readonly goneAt?: number,
  ) {
    super(message);
  }
}
