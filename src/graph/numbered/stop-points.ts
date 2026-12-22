// SPDX-License-Identifier: MIT
// Named points of a store's work at which a test stops or kills the process:
// a run stopped there must be recovered by the next. Nothing else sets one.
import type { NumberedStore } from "./store.js";

export type StopPoint =
  /** An index run is about to read what it finds. */
  | "begin"
  /** It is about to take the store; then it has, before its first rows. */
  | "claim"
  | "claimed"
  /** Under the lock of its first rows, before and after it checks that the
   * files are still those it read. */
  | "capture"
  | "captured"
  /** It has written rows whose transaction is open; then it has committed. */
  | "wrote"
  | "committed"
  /** All its files are written and decided, and its mark is still there. */
  | "finish"
  /** The completion record is about to be published; then it is. */
  | "publish"
  | "published"
  /** A completion the run did not renew is about to be removed. */
  | "withdraw"
  /** Any read is about to begin. */
  | "read";

export const stopPoints: {
  reached?: (point: StopPoint, store: NumberedStore) => void;
} = {};
