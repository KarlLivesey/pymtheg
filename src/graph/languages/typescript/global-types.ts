// SPDX-License-Identifier: MIT
import ts from "typescript";
import { fromVirtual } from "./project.js";

export {
  nodeCanDeclare,
  nodeGlobalCall,
  nodeGlobalTarget,
  nodeMemberTarget,
  nodeReceiverTypes,
} from "./global-types-node.js";

type TypeResolution = {
  resolvedTypeReferenceDirective?: { resolvedFileName: string };
};
type VisitTypeResolution = (resolution: TypeResolution, name: string) => void;

// program-reader: global-types (scoped-readers.ts PROGRAM_READERS)
const programTypes = new WeakMap<
  ts.Program,
  {
    hasNode: boolean;
    hasInstalledTypes: boolean;
    expectsNode: boolean;
    missingPackageTypes: boolean;
    /** A type entry the checkout requests, other than node's, is missing:
     * it may declare or merge any global, so the globals are incomplete. */
    incompleteGlobals: boolean;
  }
>();

/** The interpreter a hashbang line names (`#!/usr/bin/env node` is node). */
export const runtimeHashbang = (text: string) =>
  /^#![ \t]*(?:(?:\S+\/)?env(?:[ \t]+-S)?[ \t]+)?(?:\S+\/)?([^\s/]+)/.exec(
    text,
  )?.[1];
/** The file's hashbang names an interpreter other than node: its globals
 * are that runtime's, which the program does not declare. */
export function otherRuntime(source: ts.SourceFile) {
  const runtime = runtimeHashbang(source.text);
  return runtime !== undefined && runtime !== "node";
}

/** Configured and referenced types participate in the program's global scope. */
export function globalTypeAvailability(
  program: ts.Program,
  isNodeTypeFile: (path: string) => boolean,
) {
  const previous = programTypes.get(program);
  if (previous) return previous;
  const options = program.getCompilerOptions();
  const expected = new Set(options.types ?? []);
  const requested = new Set(expected);
  const available = new Set<string>();
  const compiler = program as ts.Program & {
    forEachResolvedTypeReferenceDirective: (visit: VisitTypeResolution) => void;
    getAutomaticTypeDirectiveResolutions: () =>
      | { forEach: (visit: VisitTypeResolution) => void }
      | undefined;
  };
  let hasNode = false;
  let hasInstalledTypes = false;
  // program-reader: global-types (scoped-readers.ts PROGRAM_READERS)
  for (const source of program.getSourceFiles()) {
    const path = fromVirtual(source.fileName);
    const installed =
      path?.split("/").includes("node_modules") && source.isDeclarationFile;
    if (installed) hasInstalledTypes = true;
    for (const reference of source.typeReferenceDirectives) {
      expected.add(reference.fileName);
      // An installed package's reference to a package the install left out
      // is an absent optional peer, not a missing part of this project.
      if (!installed) requested.add(reference.fileName);
    }
    if (path !== undefined && source.isDeclarationFile && isNodeTypeFile(path))
      hasNode = true;
  }
  const read: VisitTypeResolution = (result, name) => {
    const path = result.resolvedTypeReferenceDirective?.resolvedFileName;
    if (path !== undefined && program.getSourceFile(path)) available.add(name);
  };
  // program-reader: module-resolution (scoped-readers.ts PROGRAM_READERS)
  compiler.forEachResolvedTypeReferenceDirective(read);
  compiler.getAutomaticTypeDirectiveResolutions()?.forEach(read);
  const node = (name: string) => name === "node" || name === "@types/node";
  const missing = [...expected].filter((name) => !available.has(name));
  const result = {
    hasNode: hasNode || [...available].some(node),
    hasInstalledTypes,
    expectsNode: [...expected].some(node),
    missingPackageTypes: missing.some(
      (name) => !/^(?:\.{1,2}\/|\/)/.test(name),
    ),
    incompleteGlobals: missing.some(
      (name) => requested.has(name) && !node(name),
    ),
  };
  programTypes.set(program, result);
  return result;
}
