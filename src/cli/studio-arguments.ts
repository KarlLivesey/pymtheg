// SPDX-License-Identifier: MIT
/** The `studio` command's arguments (after `studio`), read where Studio
 * starts (studio-startup.ts) and where the command runs (main-commands.ts)
 * alike. Throws for arguments the command refuses. */
import { identity } from "../shared/identity.js";
import { outputPluginArguments } from "../shared/outputs.js";

export function studioArguments(args: readonly string[]) {
  const noAutoSync = args.includes("--no-auto-sync");
  const launch = outputPluginArguments(
    args.filter((arg) => arg !== "--no-auto-sync"),
  );
  const rest = [...launch.rest];
  const path = rest[0] && !rest[0].startsWith("--") ? rest.shift()! : ".";
  if (rest.length && (rest.length !== 2 || rest[0] !== "--port"))
    throw Error(
      `Use ${identity.cli} studio PATH [--port PORT] [--plugin TARGET=PATH] [--no-auto-sync]`,
    );
  const port = rest.length ? Number(rest[1]) : 0;
  if (!Number.isInteger(port) || port < 0 || port > 65535)
    throw Error(
      `--port is a whole number from 1 to 65535, or 0 for any free port; ${JSON.stringify(rest[1])} is not one.`,
    );
  return { path, port, autoSync: !noAutoSync, launch };
}
