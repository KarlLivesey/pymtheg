// SPDX-License-Identifier: MIT
// The files Pymtheg ships for reading a language, beside its own code: the
// grammars, the compiled Go reader, the tables of the standard libraries and
// the library files of the TypeScript compiler, a pinned dependency.
// The build records the sha256 of each (scripts/module-hashes.mjs). One that
// is missing or has other bytes is a damaged installation. It says nothing
// about the project, so it is never a reason to store fewer links: a run
// checks the files of each language it reads before it writes anything
// (`checkOwnFiles`), and each is checked again as it is loaded.
import { createHash } from "node:crypto";
import { readFileSync } from "node:fs";
import { createRequire } from "node:module";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import { message } from "./indexer-common.js";

/** The same from dist/ and from an installed package. */
const PACKAGE = new URL("../../", import.meta.url);

/** An index run ends with it as a cancelled one does: the stored graph stays. */
export class InstallationError extends Error {
  readonly file: string;
  constructor(file: string, cause: unknown) {
    super(
      `Pymtheg's installation is damaged: ${file} cannot be loaded (${message(cause)}). Install Pymtheg again, or restart this program if Pymtheg was just upgraded.`,
      { cause },
    );
    this.name = "InstallationError";
    this.file = file;
  }
}

/** By language, the path in the package and the sha256 of each file; null for
 * one that only has to be there. A dependency's path can name the version it
 * is of (`node_modules/name@1.2.3/…`). */
type OwnFiles = Record<string, Record<string, string | null>>;
let recorded: OwnFiles | undefined;
export const ownFiles = (): OwnFiles =>
  (recorded ??= JSON.parse(
    readFileSync(
      new URL("dist/graph/languages/own-files.json", PACKAGE),
      "utf8",
    ),
  ) as OwnFiles);

/** The compiler's version, the one dependency with files here: read once. */
let installed: string | undefined;
/** Where a file is: a dependency's, wherever the package manager put it.
 * Undefined where another version of the dependency is installed. */
function placeOf(path: string): string | undefined {
  const [folder, dependency, ...rest] = path.split("/");
  if (folder !== "node_modules") return fileURLToPath(new URL(path, PACKAGE));
  const [name, version] = dependency!.split("@");
  const manifest = createRequire(import.meta.url).resolve(
    `${name}/package.json`,
  );
  installed ??= (
    JSON.parse(readFileSync(manifest, "utf8")) as { version: string }
  ).version;
  if (version && version !== installed) return undefined;
  return join(dirname(manifest), ...rest);
}

/** The bytes of a language's own file, by its path in the package. One of a
 * version that the build does not know only has to be there. */
export function readOwnFile(language: string, path: string): Buffer {
  let file = path;
  try {
    const place = placeOf(path);
    if (!place) throw Error("another version of it is installed");
    file = place;
    const bytes = readFileSync(file);
    const dependency = path.startsWith("node_modules/");
    const sha256 = ownFiles()[language]?.[path] ?? (dependency ? null : "");
    const found = () => createHash("sha256").update(bytes).digest("hex");
    if (sha256 !== null && sha256 !== found())
      throw Error("its bytes are not the ones this version was built with");
    return bytes;
  } catch (error) {
    throw new InstallationError(file, error);
  }
}

const checked = new Set<string>();
/** Whether a file is of the version that is installed. A dependency that is
 * not there at all is a file that cannot be read. */
function applies(path: string): boolean {
  try {
    return placeOf(path) !== undefined;
  } catch {
    return true;
  }
}
/**
 * Throws an `InstallationError` unless every file of the language is whole.
 * Once in a process: a server that has loaded them goes on when another
 * version is installed in their place.
 */
export function checkOwnFiles(language: string): void {
  if (checked.has(language)) return;
  for (const path of Object.keys(ownFiles()[language] ?? {}))
    if (applies(path)) readOwnFile(language, path);
  checked.add(language);
}
