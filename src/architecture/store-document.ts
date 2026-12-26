// SPDX-License-Identifier: MIT
// One document of a revision, as it was saved.
import { RequestError } from "../shared/request-error.js";
import { type ArchitectureAccess, open } from "./access.js";
import {
  readStoreDocument,
  storeHasDocument,
  storeHasRevision,
  type ArchitectureStore,
} from "./store.js";

export async function architectureDocument(
  architecture: ArchitectureAccess,
  revision: string,
  path: string,
) {
  const store = await open(architecture);
  if (!store) throw new RequestError(404, "No architecture has been imported");
  return documentFromStore(store, revision, path);
}

export function documentFromStore(
  store: ArchitectureStore,
  revision: string,
  path: string,
) {
  if (!storeHasRevision(store, revision))
    throw new RequestError(404, "Architecture revision not found");
  if (!storeHasDocument(store, path, revision))
    throw new RequestError(404, "Architecture document not found");
  return readStoreDocument(store, revision, path);
}
