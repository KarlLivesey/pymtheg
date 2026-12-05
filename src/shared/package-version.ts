// SPDX-License-Identifier: MIT
// Pymtheg's own version (`--version`, MCP server info, doctor, report tool
// versions), read from the package's package.json, which npm always ships,
// so it cannot drift from the version npm publishes. Node only: the shared
// `identity` record stays free of file reads for the browser build.
import { readFileSync } from "node:fs";

export const packageVersion: string = String(
  (
    JSON.parse(
      readFileSync(new URL("../../package.json", import.meta.url), "utf8"),
    ) as { version?: unknown }
  ).version,
);
