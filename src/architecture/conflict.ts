// SPDX-License-Identifier: MIT
/** A request that conflicts with the design as it stands (HTTP 409). */
export class ArchitectureConflict extends Error {
  readonly status = 409;
}
