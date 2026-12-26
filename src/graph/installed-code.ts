// SPDX-License-Identifier: MIT
import { readFileSync, statSync } from "node:fs";
import { fileURLToPath } from "node:url";

/**
 * The package version and a build id: the size and modification time of
 * the MCP server's compiled graph worker. An upgrade or a rebuild changes it.
 */
export function installedCodeVersion(): string {
  const entry = fileURLToPath(
    new URL("../mcp/graph-worker.js", import.meta.url),
  );
  const manifest = fileURLToPath(
    new URL("../../package.json", import.meta.url),
  );
  const read = (path: string) => {
    try {
      const info = statSync(path);
      return `${info.size}:${info.mtimeMs}`;
    } catch {
      return "missing";
    }
  };
  let version = "unknown";
  try {
    version = String(
      (JSON.parse(readFileSync(manifest, "utf8")) as { version?: unknown })
        .version,
    );
  } catch {
    // No manifest: the build id alone.
  }
  return `${version}\u0000${read(entry)}`;
}
