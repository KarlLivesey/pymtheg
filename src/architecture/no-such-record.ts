// SPDX-License-Identifier: MIT
import { RequestError } from "../shared/request-error.js";
import type { ArchitectureView } from "./view.js";

/** IDs named in the answer; the list has them all. */
const named = 5;

/** Why no record is `id`: there is none, or more than one was given that ID,
 * and each of them has a longer one of its own instead. */
export function noSuchRecord(index: ArchitectureView, id: string) {
  const several = index
    .recordsById(new Set([id]))
    .entities.filter((record) => record.conflictOf === id);
  const [first] = several;
  if (!first) return new RequestError(404, "Architecture record not found");
  // A record of the plan is called by its ID, one of a design by its name there.
  const name = first.planning ? id.replace(/^plan:/, "") : first.key;
  const ids = several.slice(0, named).map((record) => record.id);
  return new RequestError(
    404,
    `${name} is there more than once. Ask for one of them by its own ID: ${ids.join(", ")}${several.length > named ? ", …" : ""}`,
    { several: name },
  );
}
