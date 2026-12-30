// SPDX-License-Identifier: MIT
import { statusSettled } from "../../../src/architecture/plan-progress";

/** Of an earlier version only what a record says of itself is kept, and not
 * whether its code was there by then. "Proposed" is what it says until
 * somebody says something else: that is no state of that time. */
export const isStateKept = (status: string, kind: string) =>
  status !== "proposed" || statusSettled.has(kind);
