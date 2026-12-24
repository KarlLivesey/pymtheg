// SPDX-License-Identifier: MIT
import { posix } from "node:path";
import ts from "typescript";
import { count } from "../../work.js";
import { matchesPathAlias, relativeSpecifier } from "./project-paths.js";
import { parseWithinLimit } from "./nesting-limit.js";
import { moduleNames } from "./module-names.js";
import type { Manifest } from "./workspace.js";
import {
  below,
  packageConfigs,
  packagePath,
} from "./workspace-entries-configs.js";

export { entryProvenance } from "./workspace-entries-provenance.js";

export interface UnbuiltEntry {
  proof:
    | "tsconfig-emit"
    | "project-reference"
    | "named-source"
    | "build-config";
  build: string;
  assumed?: true;
  stripInternal?: true;
  config: string;
  output: string;
  source: string;
}
export type OutputProof = UnbuiltEntry | "conflicting" | false;

const sourceExtension = /\.(?:ts|tsx|mts|cts)$/;
const inputExtension = /\.[cm]?[jt]sx?$/;
const declaration = /\.d\.(?:ts|mts|cts)$/;
const outputExtension = /\.(?:[cm]?js|jsx|d\.[cm]?ts)$/;

/** What the compiler does with these options, also where none is written. */
const compiler = ts as unknown as {
  getResolveJsonModule(options: ts.CompilerOptions): boolean;
  /** The folder that output paths repeat the inputs' paths from. */
  getCommonSourceDirectoryOfConfig(
    parsed: ts.ParsedCommandLine,
    ignoreCase: boolean,
  ): string;
};

interface JsonImport {
  from: string;
  specifier: string;
}

/** A config that writes files, and its place among all configs read. */
interface Writer {
  order: number;
  config: string;
  parsed: ts.ParsedCommandLine;
}

/** Invert the compiler's per-input emit names using the captured config. */
export function workspaceEntries(
  manifests: readonly Manifest[],
  parsedConfigs: ReadonlyMap<string, ts.ParsedCommandLine>,
  files: ReadonlyMap<string, string>,
  captured: ReadonlyMap<string, string>,
) {
  const packages = new Map(
    manifests.map((manifest) => [posix.dirname("/" + manifest.path), manifest]),
  );
  function packageOf(file: string) {
    for (let dir = posix.dirname(file); ; dir = posix.dirname(dir)) {
      if (packages.has(dir)) return dir;
      if (dir === "/") return undefined;
    }
  }
  const { configs } = packageConfigs(packages, parsedConfigs, files, packageOf);
  const explicitTargets = new Map<
    string,
    { paths: Set<string>; patterns: string[][] }
  >();
  const internalSources = new Map<string, boolean>();
  const cache = new Map<string, OutputProof | null>();
  const inputsByOutput = new WeakMap<
    ts.ParsedCommandLine,
    Map<string, string[]>
  >();
  const emitted = new Map<string, UnbuiltEntry | null>();
  let writers: ReadonlyMap<string, readonly Writer[]> | undefined;
  const staying = new Map<string, boolean>();
  let checkoutNames: ReadonlySet<string> | undefined;
  let stripping: readonly string[] | undefined;
  let imports: readonly JsonImport[] | undefined;
  const commonRootProven = new WeakMap<ts.ParsedCommandLine, boolean>();
  return {
    available: configs.size > 0 || packages.size > 0,
    explicitEntry,
    declaredOutput,
    emittedFrom,
    ownPackage,
    strips,
    proof(root: string, output: string, plainOnly: boolean) {
      // A missing JavaScript entry cannot be checked with the options and
      // types of the TypeScript source that would emit it.
      if (!declaration.test(output) || files.has(output)) return undefined;
      const key = `${root}\0${output}\0${plainOnly}`;
      if (cache.has(key)) return cache.get(key) ?? undefined;
      const match = find(root, output, plainOnly);
      cache.set(key, match ?? null);
      return match;
    },
  };

  /** The folder of a file's own package, if that has this name and says in
   * `exports` what the name leads to. */
  function ownPackage(specifier: string, from: string) {
    const root = packageOf(from);
    const { name, exports } = packages.get(root ?? "")?.json ?? {};
    return typeof name === "string" &&
      exports &&
      (specifier === name || specifier.startsWith(name + "/"))
      ? root
      : undefined;
  }

  function explicitEntry(root: string, output: string) {
    const manifest = packages.get(root);
    if (!manifest || files.has(output) || packageOf(output) !== root)
      return false;
    let targets = explicitTargets.get(root);
    if (!targets) {
      const paths = new Set<string>();
      const patterns: string[][] = [];
      const pending = [
        manifest.json.types,
        manifest.json.typings,
        manifest.json.main,
        manifest.json.exports,
        manifest.json.typesVersions,
      ];
      for (const value of pending) {
        if (value && typeof value === "object") {
          for (const child of Object.values(value)) pending.push(child);
          continue;
        }
        const path = packagePath(root, value);
        if (!path) continue;
        if (path.includes("*")) patterns.push(path.split("*"));
        else paths.add(path);
      }
      explicitTargets.set(root, (targets = { paths, patterns }));
    }
    const { paths, patterns } = targets;
    const matches = (path: string) =>
      paths.has(path) ||
      patterns.some((parts) => {
        const fixed = parts.reduce((n, part) => n + part.length, 0);
        const length = (path.length - fixed) / (parts.length - 1);
        const start = parts[0]!.length;
        return (
          Number.isInteger(length) &&
          length >= 0 &&
          parts.join(path.slice(start, start + length)) === path
        );
      });
    if (matches(output)) return true;
    if (!outputExtension.test(output)) return false;
    const stem = output.replace(outputExtension, "");
    return (
      matches(stem) ||
      (posix.basename(stem) === "index" && matches(posix.dirname(stem)))
    );
  }

  /** The manifest declares this declaration output, or the JavaScript file
   * whose types the compiler reads from it (`x.js` for `x.d.ts`). */
  function declaredOutput(root: string, output: string) {
    const sibling = output.replace(/\.d\.([cm]?)ts$/, ".$1js");
    return explicitEntry(root, output) || explicitEntry(root, sibling);
  }

  /** The inputs of a config that the compiler writes to this output. All
   * its names are worked out once, from one common folder. */
  function emitting(parsed: ts.ParsedCommandLine, output: string) {
    let byOutput = inputsByOutput.get(parsed);
    if (!byOutput) {
      inputsByOutput.set(parsed, (byOutput = new Map<string, string[]>()));
      const rootDir = compiler.getCommonSourceDirectoryOfConfig(parsed, false);
      const options = { ...parsed.options, rootDir };
      for (const file of parsed.fileNames) {
        if (!inputExtension.test(file) || declaration.test(file)) continue;
        count("typescript.outputNames");
        const one = { ...parsed, options, fileNames: [file] };
        for (const name of ts.getOutputFileNames(one, file, false))
          byOutput.set(name, [...(byOutput.get(name) ?? []), file]);
      }
    }
    return byOutput.get(output) ?? [];
  }

  /** The configs that write files, by each folder they write them below. */
  function writersInto() {
    const found = new Map<string, Writer[]>();
    let order = 0;
    for (const [config, parsed] of parsedConfigs) {
      const { outDir, declarationDir, noEmit, outFile } = parsed.options;
      if (noEmit || outFile) continue;
      const writer = { order: order++, config, parsed };
      for (const dir of new Set([outDir, declarationDir]))
        if (dir) found.set(dir, [...(found.get(dir) ?? []), writer]);
    }
    return found;
  }
  /** Those that can write a file, in the order the configs were read. */
  function writersOf(output: string): Writer[] {
    writers ??= writersInto();
    const found = new Set<Writer>();
    for (let dir = output; dir !== "/" && dir !== "."; ) {
      dir = posix.dirname(dir);
      for (const writer of writers.get(dir) ?? []) found.add(writer);
    }
    return [...found].sort((a, b) => a.order - b.order);
  }

  /**
   * The one source that the compiler writes to a file, by the output
   * folders of the configs; undefined if two sources could give it, or a
   * config with that folder has errors or inputs that do not say its common
   * folder. Only configs whose settings the checkout holds are asked: one
   * that extends a package, or a base that is not there, is passed over,
   * also where it could name another source.
   */
  function emittedFrom(output: string): UnbuiltEntry | undefined {
    let known = emitted.get(output);
    if (known === undefined)
      emitted.set(output, (known = emitterOf(output) ?? null));
    return known ?? undefined;
  }
  function emitterOf(output: string): UnbuiltEntry | undefined {
    let found: UnbuiltEntry | undefined;
    for (const { config, parsed } of writersOf(output)) {
      // 18003: the config has no inputs, so it writes nothing.
      if (parsed.errors.some(({ code }) => code !== 18003)) return undefined;
      const { rootDir, composite } = parsed.options;
      if (!parsed.fileNames.length) continue;
      if (!rootDir && !composite && !closedCommonRoot(parsed)) return undefined;
      for (const file of emitting(parsed, output)) {
        if (
          !captured.has(file.slice(1)) ||
          (found && found.source !== file.slice(1)) ||
          (rootDir && !below(file, rootDir))
        )
          return undefined;
        found ??= {
          proof: "tsconfig-emit",
          build: config.slice(1),
          config: config.slice(1),
          output: output.slice(1),
          source: file.slice(1),
        };
      }
    }
    return found;
  }

  function closedCommonRoot(parsed: ts.ParsedCommandLine) {
    let closed = commonRootProven.get(parsed);
    if (closed === undefined)
      commonRootProven.set(parsed, (closed = provesCommonRoot(parsed)));
    return closed;
  }
  function provesCommonRoot(parsed: ts.ParsedCommandLine) {
    if (parsed.options.noResolve) return true;
    // An imported source excluded by the config's file list can still widen
    // tsc's common directory. Every potential emit input must fit the root.
    const inputs = parsed.fileNames.filter((file) => !declaration.test(file));
    if (!inputs.length) return false;
    let root = posix.dirname(inputs[0]!);
    for (const file of inputs)
      while (!below(file, root)) root = posix.dirname(root);
    const { paths = {}, baseUrl, rootDirs } = parsed.options;
    const { files: named = [], include = [] } = (parsed.raw ?? {}) as {
      files?: unknown[];
      include?: unknown[];
    };
    const json = (path: unknown) =>
      typeof path === "string" && path.endsWith(".json");
    // An imported JSON file is an input too, wherever it lies.
    const readsJson = compiler.getResolveJsonModule(parsed.options);
    // One that the config names, or an alias leads to, may lie anywhere.
    if (
      readsJson &&
      [...named, ...include, ...Object.values(paths).flat()].some(json)
    )
      return false;
    const alone =
      ![...captured.keys()].some(
        (file) => !declaration.test(file) && !below("/" + file, root),
      ) &&
      (!readsJson ||
        (imports ??= jsonImports()).every(({ from, specifier }) =>
          relativeSpecifier(specifier)
            ? below(posix.join(posix.dirname(from), specifier), root)
            : !baseUrl &&
              !specifier.startsWith("#") &&
              !matchesPathAlias(specifier, Object.keys(paths)),
        ));
    return (
      alone || (!parsed.options.paths && !baseUrl && !rootDirs && staysIn(root))
    );
  }

  /** Whether no source below a folder names a file outside it. An import by
   * `#`, or of a package of the checkout, can lead anywhere. */
  function staysIn(root: string) {
    let stays = staying.get(root);
    if (stays !== undefined) return stays;
    checkoutNames ??= new Set(
      [...packages.values()].flatMap(({ json: { name } }) =>
        typeof name === "string" ? [name] : [],
      ),
    );
    const names = checkoutNames;
    const outside = (from: string, name: string) => {
      if (/^\.{0,2}\//.test(name) || /^\.{1,2}$/.test(name)) {
        const at = posix.resolve(posix.dirname(from), name);
        return at !== root && !below(at, root);
      }
      const [scope, rest] = name.split("/");
      return (
        name.startsWith("#") ||
        names.has(scope!.startsWith("@") ? `${scope}/${rest}` : scope!)
      );
    };
    stays = true;
    for (const [path, text] of captured) {
      const from = "/" + path;
      if (!inputExtension.test(path) || !below(from, root)) continue;
      // Only a file with such a text in quotes is parsed.
      if (
        ![...text.matchAll(/(["'`])((?:(?!\1)[^\n])+)\1/g)].some(([, , quoted]) =>
          outside(from, quoted!),
        )
      )
        continue;
      count("typescript.outsideParses");
      const parsed = parseWithinLimit(path, text, ts.ScriptTarget.Latest, true);
      if (
        "failure" in parsed ||
        moduleNames(parsed.source).some((name) => outside(from, name)) ||
        parsed.source.referencedFiles.some(({ fileName }) =>
          outside(from, "./" + fileName),
        )
      ) {
        stays = false;
        break;
      }
    }
    staying.set(root, stays);
    return stays;
  }
  /** Every import of a JSON file in the checkout. */
  function jsonImports() {
    const found: JsonImport[] = [];
    for (const [path, text] of captured) {
      if (!inputExtension.test(path) || !text.includes(".json")) continue;
      const parsed = parseWithinLimit(path, text, ts.ScriptTarget.Latest, true);
      // A file past the nesting limit fails, and says nothing.
      if ("failure" in parsed) continue;
      for (const specifier of moduleNames(parsed.source))
        if (specifier.endsWith(".json"))
          found.push({ from: "/" + path, specifier });
    }
    return found;
  }

  /** Whether a config over this package leaves out `@internal` members. */
  function strips(root: string) {
    stripping ??= [...parsedConfigs]
      .filter(([, { options }]) => options.stripInternal)
      .map(([path]) => path);
    return (
      stripping.some(
        (path) => below(root, posix.dirname(path)) || below(path, root),
      ) && mayStrip(root)
    );
  }
  function mayStrip(root: string) {
    let present = internalSources.get(root);
    if (present === undefined) {
      present = false;
      for (const [path, text] of captured)
        if (below("/" + path, root) && text.includes("@internal")) {
          present = true;
          break;
        }
      internalSources.set(root, present);
    }
    return present;
  }

  function find(
    root: string,
    output: string,
    plainOnly: boolean,
  ): OutputProof | undefined {
    const manifest = packages.get(root);
    if (!manifest || packageOf(output) !== root) return undefined;
    const matches: UnbuiltEntry[] = [];
    // Without a plain tsc build, a package config maps only an output the
    // manifest declares (types, main, exports, typesVersions), by the
    // compiler's own outDir/rootDir emit names (assumption-marked).
    const declared = declaredOutput(root, output);
    for (const config of configs.get(root) ?? []) {
      if (config.assumed && (plainOnly || !declared)) continue;
      // A config that writes nothing speaks only where no other does.
      if (config.parsed.options.noEmit && matches.length) continue;
      const { parsed } = config;
      const { options } = parsed;
      const folder = options.declarationDir ?? options.outDir;
      if (!folder || !below(output, folder)) continue;
      if (parsed.errors.length || options.outFile) return false;
      for (const file of emitting(parsed, output)) {
        if (
          !sourceExtension.test(file) ||
          !captured.has(file.slice(1)) ||
          packageOf(file) !== root ||
          (options.rootDir && !below(file, options.rootDir))
        )
          return false;
        if (!options.rootDir && !options.composite) {
          if (!closedCommonRoot(parsed)) return false;
        }
        // A re-export can pull in a source outside the configured input set.
        const sourceRoot = config.assumed
          ? (options.rootDir ??
            (options.composite ? posix.dirname(config.path) : "/"))
          : "/";
        if (options.stripInternal && mayStrip(sourceRoot)) return false;
        matches.push({
          proof: "tsconfig-emit",
          build: config.build,
          ...(config.assumed && { assumed: true }),
          ...(options.stripInternal && { stripInternal: true }),
          config: config.path.slice(1),
          output: output.slice(1),
          source: file.slice(1),
        });
      }
    }
    return matches.every((match) => match.source === matches[0]?.source)
      ? (matches.find((match) => !match.assumed) ?? matches[0])
      : "conflicting";
  }
}
