// SPDX-License-Identifier: MIT
// The files Pymtheg ships for reading a language, beside its own code: the
// grammars, the compiled Go reader and the tables of the standard libraries.
// The build records the sha256 of each (scripts/module-hashes.mjs). One that
// is missing or has other bytes is a damaged installation. It says nothing
// about the project, so it is never a reason to store fewer links: a run
// checks the files of each language it reads before it writes anything
// (`checkOwnFiles`), and each is checked again as it is loaded.
import { createHash } from "node:crypto";
import { readFileSync } from "node:fs";
import { fileURLToPath } from "node:url";
import { message } from "./indexer-common.js";

/** The same from dist/ and from an installed package. */
const PACKAGE = new URL("../../", import.meta.url);

/** An index run ends with it as a cancelled one does: the stored graph stays. */
export class InstallationError extends Error {
  constructor(file: string, cause: unknown) {
    super(
      `Pymtheg's installation is damaged: ${file} cannot be loaded (${message(cause)}). Install Pymtheg again, or restart this program if Pymtheg was just upgraded.`,
      { cause },
    );
    this.name = "InstallationError";
  }
}

/** By language, the path in the package and the sha256 of each file. */
type OwnFiles = Record<string, Record<string, string>>;
let recorded: OwnFiles | undefined;
export const ownFiles = (): OwnFiles =>
  (recorded ??= JSON.parse(
    readFileSync(
      new URL("dist/graph/languages/own-files.json", PACKAGE),
      "utf8",
    ),
  ) as OwnFiles);

/** The bytes of a language's own file, by its path in the package. */
export function readOwnFile(language: string, path: string): Buffer {
  const file = fileURLToPath(new URL(path, PACKAGE));
  try {
    const bytes = readFileSync(file);
    const sha256 = createHash("sha256").update(bytes).digest("hex");
    if (sha256 !== ownFiles()[language]?.[path])
      throw Error("its bytes are not the ones this version was built with");
    return bytes;
  } catch (error) {
    throw new InstallationError(file, error);
  }
}

const checked = new Set<string>();
/**
 * Throws an `InstallationError` unless every file of the language is whole.
 * Once in a process: a server that has loaded them goes on when another
 * version is installed in their place.
 */
export function checkOwnFiles(language: string): void {
  if (checked.has(language)) return;
  for (const path of Object.keys(ownFiles()[language] ?? {}))
    readOwnFile(language, path);
  checked.add(language);
}
