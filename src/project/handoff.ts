// SPDX-License-Identifier: MIT
import { createHash } from "node:crypto";
import { readdir, realpath } from "node:fs/promises";
import { extname, join } from "node:path";
import { designFiles } from "../architecture/design-folder.js";
import { compareManifests } from "../architecture/manifest.js";
import { sourceIncluded } from "../language/source-selection.js";
import { hash, identity } from "../shared/identity.js";
import { compareText, sortedJson } from "../shared/order.js";
import { sourceFileByteLimit } from "../shared/source-limits.js";
import {
  directoryMayContainSource,
  sourceDirectoryExcluded,
} from "../shared/source-policy.js";
import { readSourceChunks } from "../shared/source-read.js";
import { designFolder, designFolderFiles } from "../storage/layout.js";
import { loadConfig } from "./config.js";

/** Compare the files a recipient has, without opening or reconciling a store. */
async function inventory(directory: string, signal: AbortSignal) {
  const root = await realpath(directory);
  const { config } = await loadConfig(root).catch((error: unknown) => {
    throw Error(
      `Cannot read ${identity.projectConfig} in ${JSON.stringify(directory)}. ${String(error)}`,
      { cause: error },
    );
  });
  const models: { path: string; hash: string }[] = [];
  const folders = [""];
  for (const prefix of folders) {
    signal.throwIfAborted();
    for (const entry of await readdir(join(root, prefix), {
      withFileTypes: true,
    })) {
      if (sourceDirectoryExcluded(entry.name, config.sources)) continue;
      const path = prefix + entry.name;
      if (entry.isDirectory()) {
        if (directoryMayContainSource(path, config.sources))
          folders.push(path + "/");
      } else if (
        entry.isFile() &&
        extname(path) === identity.extension &&
        sourceIncluded(path, config.sources)
      ) {
        const digest = createHash("sha256");
        try {
          await readSourceChunks(
            join(root, path),
            signal,
            sourceFileByteLimit,
            (bytes) => digest.update(bytes),
          );
        } catch (error) {
          throw Error(`Cannot read ${JSON.stringify(path)}. ${String(error)}`, {
            cause: error,
          });
        }
        models.push({ path, hash: digest.digest("hex") });
      }
    }
  }
  models.sort((a, b) => compareText(a.path, b.path));
  const scenarios = Object.keys(config.scenarios)
    .sort(compareText)
    .map((path) => ({
      path,
      hash: hash(sortedJson(config.scenarios[path])),
    }));
  return { models, scenarios, design: sharedDesign(root, signal) };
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

export async function compareHandoff(
  before: string,
  after: string,
  signal: AbortSignal,
) {
  const left = await inventory(before, signal);
  const right = await inventory(after, signal);
  return {
    models: compareManifests(left.models, right.models),
    scenarios: compareManifests(left.scenarios, right.scenarios),
    designFiles: compareManifests(left.design, right.design),
  };
}
