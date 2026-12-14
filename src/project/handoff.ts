// SPDX-License-Identifier: MIT
import type { Dirent } from "node:fs";
import { readdir, realpath } from "node:fs/promises";
import { extname, join } from "node:path";
import { designFiles } from "../architecture/design-folder.js";
import { compareManifests, type Manifest } from "../architecture/manifest.js";
import { sourceIncluded } from "../language/source-selection.js";
import { hash, identity } from "../shared/identity.js";
import { compareText, sortedJson } from "../shared/order.js";
import {
  directoryMayContainSource,
  sourceDirectoryExcluded,
  type SourcePolicy,
} from "../shared/source-policy.js";
import { sourceFileHasher } from "../shared/source-read.js";
import { designFolder, designFolderFiles } from "../storage/layout.js";
import { loadConfig } from "./config.js";

/** Compare the files a recipient has, without opening or reconciling a store. */
export async function inventory(directory: string, signal: AbortSignal) {
  const root = await realpath(directory);
  const { config } = await loadConfig(root).catch((error: unknown) => {
    throw Error(
      `Cannot read ${identity.projectConfig} in ${JSON.stringify(directory)}. ${String(error)}`,
      { cause: error },
    );
  });
  const scenarios = Object.keys(config.scenarios)
    .sort(compareText)
    .map((path) => ({
      path,
      hash: hash(sortedJson(config.scenarios[path])),
    }));
  return {
    models: modelFiles(root, config.sources, signal),
    scenarios,
    designFiles: sharedDesign(root, signal),
  };
}

/** A directory sorts as its name plus "/", so each subtree yields its
 * paths in the same order as sorting the full inventory. */
async function* modelFiles(
  root: string,
  policy: SourcePolicy | undefined,
  signal: AbortSignal,
  prefix = "",
  fileHash = sourceFileHasher(),
): AsyncGenerator<{ path: string; hash: string }> {
  signal.throwIfAborted();
  const key = (entry: Dirent) =>
    entry.isDirectory() ? entry.name + "/" : entry.name;
  // Stay cancellable when whole subtrees have no selected models.
  const listed = await readdir(join(root, prefix), { withFileTypes: true });
  signal.throwIfAborted();
  const entries = listed
    .filter((entry) => !sourceDirectoryExcluded(entry.name, policy))
    .sort((a, b) => compareText(key(a), key(b)));
  for (const entry of entries) {
    const path = prefix + entry.name;
    if (entry.isDirectory()) {
      if (directoryMayContainSource(path, policy))
        yield* modelFiles(root, policy, signal, path + "/", fileHash);
    } else if (
      entry.isFile() &&
      extname(path) === identity.extension &&
      sourceIncluded(path, policy)
    ) {
      signal.throwIfAborted();
      let digest: string;
      try {
        digest = fileHash(join(root, path));
      } catch (error) {
        throw Error(`Cannot read ${JSON.stringify(path)}. ${String(error)}`, {
          cause: error,
        });
      }
      yield { path, hash: digest };
    }
  }
}

function* sharedDesign(root: string, signal: AbortSignal) {
  const files = designFiles(root, () => undefined, "strict");
  if (!files) return;
  for (const [path, file] of files) {
    signal.throwIfAborted();
    if (!Object.hasOwn(designFolderFiles, path))
      yield { path: designFolder + "/" + path, hash: file.digest };
  }
}

export type HandoffInventory = Record<
  "models" | "scenarios" | "designFiles",
  Manifest
>;

export async function compareHandoff(
  left: HandoffInventory,
  after: string,
  signal: AbortSignal,
) {
  const right = await inventory(after, signal);
  return {
    models: await compareManifests(left.models, right.models, signal),
    scenarios: await compareManifests(left.scenarios, right.scenarios, signal),
    designFiles: await compareManifests(
      left.designFiles,
      right.designFiles,
      signal,
    ),
  };
}
