// SPDX-License-Identifier: MIT
import { graphStorage } from "../dist/graph/store.js";

/** Writes a file, and what its links are decided to be, as an index run. */
export function writeRun(store, file, resolutions = []) {
  const storage = graphStorage(store);
  storage.beginIndexRun();
  storage.replaceFile(file);
  storage.finishFiles();
  storage.replaceAnalysis(file.module, { resolutions, links: [] });
  storage.finishIndexRun();
}
