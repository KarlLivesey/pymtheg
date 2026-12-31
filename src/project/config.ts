// SPDX-License-Identifier: MIT
import { layout, storagePath, findProjectRoot } from "../storage/local.js";
import { readFile, realpath, stat } from "node:fs/promises";
import { relative, sep } from "node:path";
import { projectConfig, type ProjectConfig } from "../shared/config.js";
import { hash } from "../shared/identity.js";
import { parseIntegerJson } from "../shared/integer-json.js";
import { jsonProblem } from "../shared/json-problem.js";
import { decodeUtf8 } from "../shared/text.js";
/** Every refusal names the file: whoever reads it has to find it. */
export async function loadConfig(
  root: string,
): Promise<{ config: ProjectConfig; hash: string | null }> {
  try {
    const file = await realpath(storagePath(root, "settings"));
    const child = relative(await realpath(root), file);
    if (child === ".." || child.startsWith(".." + sep))
      throw Error(`${layout.settings} is outside the project root`);
    if ((await stat(file)).size > 2 * 1024 * 1024)
      throw Error(`${layout.settings} exceeds 2 MiB`);
    const text = decodeUtf8(await readFile(file), file);
    return { config: configIn(text), hash: hash(text) };
  } catch (e) {
    if ((e as NodeJS.ErrnoException).code === "ENOENT")
      return { config: { version: 1, scenarios: {} }, hash: null };
    throw e;
  }
}
function configIn(text: string): ProjectConfig {
  let value: unknown;
  try {
    value = parseIntegerJson(text);
  } catch (error) {
    throw Error(
      `${layout.settings} is not valid JSON${jsonProblem(text, error)}`,
      { cause: error },
    );
  }
  try {
    return projectConfig(value);
  } catch (error) {
    const why = error instanceof Error ? error.message : String(error);
    throw Error(`${layout.settings} cannot be used: ${why}`, { cause: error });
  }
}
export async function findConfig(
  start: string,
): Promise<{ root: string; config: ProjectConfig; hash: string | null }> {
  const root = findProjectRoot(start);
  return { root, ...(await loadConfig(root)) };
}
