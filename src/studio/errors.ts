// SPDX-License-Identifier: MIT
/** A Studio request failure carrying the HTTP status the server reports. */
export class StudioError extends Error {
  constructor(
    readonly status: number,
    message: string,
  ) {
    super(message);
  }
}
