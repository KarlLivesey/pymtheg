// SPDX-License-Identifier: MIT
import ts from "typescript";
import type { LibraryTarget } from "../../types.js";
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
    otherGlobals: ReadonlySet<string>;
    otherRuntime: boolean;
    missingTestFrameworks: ReadonlySet<string>;
    competingTestRequests: readonly string[];
  }
>();
const testGlobals = [
  "afterAll",
  "afterEach",
  "beforeAll",
  "beforeEach",
  "describe",
  "expect",
  "it",
  "test",
];
// Public ambient entry points. The package name or a similarly named
// identifier on its own does not opt a program into these globals.
const frameworkTypes = new Map([
  ["vitest/globals", "vitest"],
  ["jest", "jest"],
  ["@types/jest", "jest"],
  ["mocha", "mocha"],
  ["@types/mocha", "mocha"],
]);
const frameworkGlobals = new Map<string, readonly string[]>([
  ["vitest", [...testGlobals, "assert", "suite", "vi", "vitest"]],
  ["jest", [...testGlobals, "fit", "jest", "xdescribe", "xit", "xtest"]],
  [
    "mocha",
    [
      "after",
      "afterEach",
      "before",
      "beforeEach",
      "context",
      "describe",
      "it",
      "specify",
      "suite",
      "suiteSetup",
      "suiteTeardown",
      "test",
      "teardown",
      "setup",
      "xcontext",
      "xdescribe",
      "xit",
      "xspecify",
    ],
  ],
]);
// These requests may add ambient bindings outside the framework inventory.
// Cypress bundles Mocha and exposes bare Chai assertions. The default
// jest-dom entry references Jest types, unlike its Vitest entry.
const chaiGlobals = ["expect", "assert"];
const jasmineGlobals = testGlobals
  .filter((name) => name !== "test")
  .concat("fit", "xdescribe", "xit");
const qunitGlobals = ["expect", "test"];
const competingTestTypes = new Map<string, readonly string[]>([
  ["cypress", [...frameworkGlobals.get("mocha")!, ...chaiGlobals]],
  ["chai", chaiGlobals],
  ["@types/chai", chaiGlobals],
  ["jasmine", jasmineGlobals],
  ["@types/jasmine", jasmineGlobals],
  ["@wdio/globals", ["expect"]],
  ["@wdio/globals/types", ["expect"]],
  ["expect-webdriverio", ["expect"]],
  ["qunit", qunitGlobals],
  ["@types/qunit", qunitGlobals],
  ["@testing-library/jest-dom", frameworkGlobals.get("jest")!],
]);
export const competingTestNames = (request: string) =>
  competingTestTypes.get(request);

const testGlobalNames = new Set([...frameworkGlobals.values()].flat());
export const isTestGlobal = (name: string) => testGlobalNames.has(name);
const ambientGlobals = new Map<string, readonly string[]>([
  ["vite/client", ["ImportMeta", "ImportMetaEnv"]],
  ["react", ["React", "JSX"]],
  ["@types/react", ["React", "JSX"]],
]);
// These are shared Web APIs documented for Bun, Workers and Deno. Ambient
// test or build-tool packages have no such web-platform surface.
const environmentGlobals =
  "AbortController AbortSignal Blob Body BroadcastChannel Console DOMException Event EventTarget File FormData Headers ReadableStream ReadableStreamDefaultReader ReadableStreamDefaultController Request RequestInit Response ResponseInit TextDecoder TextEncoder TransformStream URL URLSearchParams WebSocket WritableStream console crypto fetch performance queueMicrotask setInterval setTimeout clearInterval clearTimeout structuredClone".split(
    " ",
  );
const environmentTypes = new Set([
  "bun",
  "bun-types",
  "@types/bun",
  "@cloudflare/workers-types",
  "deno.window",
  "deno.worker",
]);
const isEnvironment = (name: string) =>
  environmentTypes.has(name) || name.startsWith("@cloudflare/workers-types/");

function missingAmbientGlobals(name: string): readonly string[] {
  return isEnvironment(name)
    ? environmentGlobals
    : (frameworkGlobals.get(frameworkTypes.get(name) ?? "") ??
        ambientGlobals.get(name) ??
        []);
}

export function testGlobalTargets(
  name: string,
  providers: ReadonlySet<string>,
  call: boolean,
): LibraryTarget[] {
  if (call && (name === "vi" || name === "vitest" || name === "jest"))
    return [];
  return [...providers].flatMap((unit) =>
    frameworkGlobals.get(unit)?.includes(name)
      ? [{ ecosystem: "npm", unit, symbol: name, evidence: "declared-builtin" }]
      : [],
  );
}

export const isTestFramework = (unit: string) => frameworkGlobals.has(unit);
/**
 * C-42 (narrowed D23): a unit that is a test framework or a competing test
 * package (an assertion library, another runner's types), or a scoped part
 * of one (`@vitest/expect`, `@jest/globals`). Their globals are
 * alternatives: a file runs under one of them.
 */
export const isTestPackage = (unit: string) =>
  frameworkGlobals.has(unit) ||
  frameworkTypes.has(unit) ||
  competingTestTypes.has(unit) ||
  ["@vitest", "@jest"].some((scope) => unit.startsWith(`${scope}/`));

export function testSetupFramework(specifier: string): string | undefined {
  return specifier === "vitest/globals" || specifier.startsWith("@types/")
    ? frameworkTypes.get(specifier)
    : undefined;
}

export const runtimeHashbang = (text: string) =>
  /^#![ \t]*(?:(?:\S+\/)?env(?:[ \t]+-S)?[ \t]+)?(?:\S+\/)?(node|bun|deno)(?:[ \t\r\n]|$)/.exec(
    text,
  )?.[1];

/** Configured and referenced types participate in the program's global scope. */
export function globalTypeAvailability(
  program: ts.Program,
  isNodeTypeFile: (path: string) => boolean,
  typePackageUnredirected: (name: string, source: string) => boolean,
) {
  const previous = programTypes.get(program);
  if (previous) return previous;
  const options = program.getCompilerOptions();
  const expected = new Set(options.types ?? []);
  const checkoutRequests = new Set(expected);
  const frameworkRequests = new Map<string, string[]>();
  const request = (name: string, source: string) => {
    if (!frameworkTypes.has(name)) return;
    const requests = frameworkRequests.get(name) ?? [];
    requests.push(source);
    frameworkRequests.set(name, requests);
  };
  if (typeof options.configFilePath === "string")
    for (const name of expected) request(name, options.configFilePath);
  const available = new Set<string>();
  const unavailable = new Set<string>();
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
      // Installed declarations influence test globals through the checker.
      // A missing transitive reference cannot add a speculative provider.
      if (!installed) {
        checkoutRequests.add(reference.fileName);
        request(reference.fileName, source.fileName);
      }
    }
    const runtime =
      path !== undefined ? runtimeHashbang(source.text) : undefined;
    if (runtime === "bun" || runtime === "deno")
      expected.add(runtime === "bun" ? "bun-types" : "deno.window");
    if (path !== undefined && source.isDeclarationFile && isNodeTypeFile(path))
      hasNode = true;
  }
  const read: VisitTypeResolution = (result, name) => {
    const path = result.resolvedTypeReferenceDirective?.resolvedFileName;
    if (path !== undefined && program.getSourceFile(path)) available.add(name);
    else unavailable.add(name);
  };
  // program-reader: module-resolution (scoped-readers.ts PROGRAM_READERS)
  compiler.forEachResolvedTypeReferenceDirective(read);
  compiler.getAutomaticTypeDirectiveResolutions()?.forEach(read);
  const node = (name: string) => name === "node" || name === "@types/node";
  const missing = [...expected].filter((name) => !available.has(name));
  const missingTestFrameworks = new Set<string>();
  // A custom type root can provide its own package under a framework name.
  // In that case only a captured declaration can establish the provider.
  if (!options.typeRoots)
    for (const name of missing) {
      const framework = frameworkTypes.get(name);
      const sources = frameworkRequests.get(name);
      if (
        framework &&
        sources?.every(
          (source) =>
            typePackageUnredirected(name, source) &&
            (framework === "vitest" ||
              typePackageUnredirected(`@types/${framework}`, source)),
        )
      )
        missingTestFrameworks.add(framework);
    }
  const result = {
    hasNode: hasNode || [...available].some(node),
    hasInstalledTypes,
    expectsNode: [...expected].some(node),
    missingPackageTypes: missing.some(
      (name) => !/^(?:\.{1,2}\/|\/)/.test(name),
    ),
    otherGlobals: new Set(missing.flatMap(missingAmbientGlobals)),
    otherRuntime: [...expected].some(isEnvironment),
    missingTestFrameworks,
    competingTestRequests: [...expected].filter(
      (name) =>
        competingTestTypes.has(name) &&
        (!hasInstalledTypes ||
          (checkoutRequests.has(name) &&
            (!available.has(name) || unavailable.has(name)))),
    ),
  };
  programTypes.set(program, result);
  return result;
}
