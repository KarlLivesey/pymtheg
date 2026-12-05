// SPDX-License-Identifier: MIT
/** Library unit identities: import specifiers, installed and bundled
 * declarations, and the dependency ranges manifests declare for them. */
import { isBuiltin } from "node:module";
import { posix } from "node:path";
import type { LibraryTarget } from "../../types.js";
import { registryRange, type Manifest } from "./workspace.js";

export interface Unit {
  ecosystem: string;
  unit: string;
  subpath?: string;
  registry?: true;
  pin?: { version: string; versionSource: string };
  installedRoot?: string;
}

export function packageUnit(specifier: string): Unit | undefined {
  if (isBuiltin(specifier))
    return { ecosystem: "node", unit: specifier.replace(/^node:/, "") };
  return registryUnit(specifier);
}

export function registryUnit(specifier: string): Unit | undefined {
  const match =
    /^((?:npm|jsr):)?((?:@[\w.-]+\/)?[\w.-]+)(?:@([\w.^~*+-]+))?(?:\/([\w./-]+))?$/.exec(
      specifier,
    );
  if (
    !match ||
    !storableName(match[2]!) ||
    (match[3] && !match[1]) ||
    (match[4] &&
      !match[4].split("/").every((part) => part && !/^\.{1,2}$/.test(part))) ||
    /^\.{1,2}$/.test(match[2]!)
  )
    return undefined;
  return {
    ecosystem: match[1] === "jsr:" ? "jsr" : "npm",
    unit: match[2]!,
    ...(match[1] && { registry: true }),
    ...(match[4] ? { subpath: match[4] } : {}),
  };
}

function hasControlCharacter(text: string): boolean {
  for (let index = 0; index < text.length; index++) {
    const code = text.charCodeAt(index);
    if (code <= 0x1f || code === 0x7f) return true;
  }
  return false;
}

export function storableName(name: string): boolean {
  return (
    name.length > 0 &&
    name.length <= 1024 &&
    name.trim() === name &&
    !hasControlCharacter(name)
  );
}

export function importedTarget(unit: Unit, symbol?: string): LibraryTarget {
  return {
    ecosystem: unit.ecosystem,
    unit: unit.unit,
    ...(symbol !== undefined
      ? { symbol: unit.subpath ? `${unit.subpath}:${symbol}` : symbol }
      : {}),
    evidence: symbol === undefined ? "import-path" : "import-binding",
    ...unit.pin,
  };
}

/** Compare identities without collapsing distinct importer versions. */
export const libraryKey = (target: LibraryTarget): string =>
  JSON.stringify([
    target.ecosystem,
    target.unit,
    target.symbol,
    target.version,
  ]);

export function bundledLibraryUnit(filename: string): Unit {
  const name = posix.basename(filename);
  if (/^lib\.(?:dom|webworker|scripthost)(?:\.|$)/.test(name))
    return { ecosystem: "dom", unit: "dom" };
  return { ecosystem: "typescript-lib", unit: "es" };
}

export const exactVersion =
  /^(?:0|[1-9]\d*)\.(?:0|[1-9]\d*)\.(?:0|[1-9]\d*)(?:-[\da-z-]+(?:\.[\da-z-]+)*)?(?:\+[\da-z-]+(?:\.[\da-z-]+)*)?$/i;
export const dependencyFields = [
  "dependencies",
  "devDependencies",
  "optionalDependencies",
  "peerDependencies",
] as const;
export const dependencyValues = (
  manifest: Manifest | undefined,
  name: string,
) =>
  dependencyFields.flatMap((field) => {
    const value = manifest?.json[field];
    return value && typeof value === "object" && Object.hasOwn(value, name)
      ? [(value as Record<string, unknown>)[name]]
      : [];
  });
export const localDependency = (value: unknown): boolean =>
  typeof value === "string" &&
  /^(?:workspace:|file:|link:|portal:|\.{1,2}\/|\/)/.test(value);

export function registryDependency(name: string, value: string) {
  const alias = /^npm:((?:@[\w.-]+\/)?[\w.-]+)(?:@(.+))?$/.exec(value);
  const actual = alias ? alias[1]! : name;
  const range = alias ? (alias[2] ?? "*") : value;
  const unit = registryUnit(actual);
  const known = registryRange(range);
  // An unknown range still identifies the registry dependency by its unit,
  // but never yields a version pin.
  return unit && known
    ? { unit: unit.unit, range, alias: !!alias, rangeKnown: known === "known" }
    : undefined;
}
