// SPDX-License-Identifier: MIT
/** The meta keys a store keeps about the design folder (design-marks.ts),
 * and the rule it loads a folder under. */
import { heldDigestMark } from "./design-folder.js";

export const written = heldDigestMark,
  /** Set (to `trackedForm`) when the folder was held with its recorded
   * changes and design rows tracked. */
  tracked = "design-text-tracked",
  /** The native plan's hash when the folder was last held by a save. */
  heldPlan = "design-text-plan",
  dirty = "design-text-dirty",
  loading = "design-text-loading",
  writing = "design-text-writing",
  /** The store revision whose design the folder held when it was last
   * written or loaded. */
  writtenRevision = "design-text-revision",
  /** The rule (`loadRule`) the folder was held under. */
  heldRule = "design-text-rule",
  /** After a load of a folder not in the form this store writes it (a
   * minified record file, say): the digest of the store's own text of what
   * it loaded, which a later look compares the store with. A folder a write
   * leaves is that text, so a hold clears it. */
  heldRender = "design-text-render",
  /** The folder digest a load read the store's head from. While it is
   * `written` still, no write has changed the folder or the store since,
   * and the head's documents are what parsing that folder gives
   * (design-contained-edit.ts). */
  loadedFolder = "design-text-loaded";
/** How a folder is loaded: a store holding a folder under another rule
 * (an earlier release's) loads it again once, so what that rule read
 * wrongly is read again. Only a load sets it: a folder a write left is
 * checked by the next load, unless it is the first folder the store
 * holds. "2": each record file is checked against the
 * plan schema, and a record without `links` takes its default. */
export const loadRule = "2";
