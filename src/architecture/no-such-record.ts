// SPDX-License-Identifier: MIT
import { RequestError } from "../shared/request-error.js";
import { saidId } from "../shared/said-id.js";
import type { ArchitectureView } from "./view.js";

/** IDs named in the answer; the list has them all. */
const named = 5;

/** Why no record is `id`: there is none, or more than one was given that ID,
 * and each of them has a longer one of its own instead. */
export function noSuchRecord(index: ArchitectureView, id: string) {
  const several = index
    .recordsById(new Set([id]))
    .entities.filter((record) => record.conflictOf === id);
  if (!several.length)
    return new RequestError(404, "Architecture record not found");
  const ids = several.slice(0, named).map((record) => record.id);
  return new RequestError(
    404,
    `${saidId(id)} is there more than once. Ask for one of them by its own ID: ${ids.join(", ")}${several.length > named ? ", …" : ""}`,
    { several: id },
  );
}
