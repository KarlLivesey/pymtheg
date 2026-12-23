// SPDX-License-Identifier: MIT
import { message } from "./indexer-common.js";

/**
 * A file of Pymtheg's own is missing or damaged. That says nothing about the
 * project, so an index run it stops ends there and leaves the stored graph
 * as it was, as a cancelled one does.
 */
export class InstallationError extends Error {
  constructor(file: string, cause: unknown) {
    super(
      `Pymtheg's installation is damaged: ${file} cannot be loaded (${message(cause)}). Install Pymtheg again.`,
      { cause },
    );
    this.name = "InstallationError";
  }
}
