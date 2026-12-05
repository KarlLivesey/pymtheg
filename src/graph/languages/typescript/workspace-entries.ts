// SPDX-License-Identifier: MIT
import { posix } from "node:path";
import ts from "typescript";
import { entryBuildGuards } from "./entry-build.js";
import {
  type Convention,
  entryConventions,
  namedConfigs,
} from "./entry-convention.js";
import type { Manifest } from "./workspace.js";
import {
  below,
  packageConfigs,
  packagePath,
  scriptsOf,
} from "./workspace-entries-configs.js";

export { entryProvenance } from "./workspace-entries-provenance.js";

export interface UnbuiltEntry {
  proof: "tsconfig-emit" | "project-reference" | Convention;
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

/** Invert the compiler's per-input emit names using the captured config. */
export function workspaceEntries(
  manifests: readonly Manifest[],
  parsedConfigs: ReadonlyMap<string, ts.ParsedCommandLine>,
  files: ReadonlyMap<string, string>,
  captured: ReadonlyMap<string, string>,
  /**
   * Every config read completely, also those whose `extends` names a
   * package (left out of `parsedConfigs`, which only holds configs whose
   * emit paths are scoped): their `stripInternal` counts (C-46 review).
   */
  allConfigs: ReadonlyMap<string, ts.ParsedCommandLine> = parsedConfigs,
  /** Configs whose settings are incomplete or unknown: a base that was not
   * read, or a config that failed to read (C-46 review 4). */
  incompleteConfigs: ReadonlySet<string> = new Set(),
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
  const { configs, plainPackages, invalidBuildTrees } = packageConfigs(
    packages,
    parsedConfigs,
    files,
    packageOf,
  );
  const excluded = entryBuildGuards(files, packageOf);
  const conventions = entryConventions(
    files,
    captured,
    packageOf,
    new Map(
      [...packages].map(([root, manifest]) => [
        root,
        namedConfigs(root, scriptsOf(manifest)),
      ]),
    ),
    (root) => {
      const name = packages.get(root)?.json.name;
      return typeof name === "string" ? name : undefined;
    },
    (root) => {
      const manifest = packages.get(root);
      if (!manifest) return undefined;
      const named =
        JSON.stringify(scriptsOf(manifest) ?? {}) +
        JSON.stringify(manifest.json.wireit ?? {});
      if (/\bdts-bundle-generator\b/.test(named)) return "dts-bundle-generator";
      if (/\bapi-extractor\b/.test(named)) return "api-extractor";
      return undefined;
    },
  );
  /** Outputs whose tsc mapping a build guard refused for another producer,
   * with the guard. */
  const refusedFor = new Map<string, string>();
  const otherProducer = new Set([
    "declaration-rollup",
    "wireit-wrapper",
    "bundler-config-unverified",
    "bundler-config-entry",
    "different-entry",
  ]);
  const explicitTargets = new Map<
    string,
    { paths: Set<string>; patterns: string[][] }
  >();
  const internalSources = new Map<string, boolean>();
  const cache = new Map<string, OutputProof | null>();
  const nativeConfigs = new WeakMap<
    ts.ParsedCommandLine,
    ts.ParsedCommandLine
  >();
  const declarationsByStem = new Set(
    [...captured.keys()]
      .filter((file) => declaration.test(file))
      .map((file) => posix.basename(file).replace(declaration, "")),
  );
  return {
    // C-46: a convention can route a package with no emitting config.
    available: configs.size > 0 || packages.size > 0,
    explicitEntry,
    proof(root: string, output: string, plainOnly: boolean) {
      // A missing JavaScript entry cannot be checked with the options and
      // types of the TypeScript source that would emit it.
      if (!declaration.test(output) || files.has(output)) return undefined;
      const key = `${root}\0${output}\0${plainOnly}`;
      if (cache.has(key)) return cache.get(key) ?? undefined;
      let match = find(root, output, plainOnly);
      // C-46: no compiler config emits here, or one does but another
      // producer (a roll-up, a bundler, a wrapper) writes the output: a
      // stated convention may name the source. A refusal from the
      // compiler's own facts stands.
      if (
        !plainOnly &&
        (match === undefined ||
          (match === false && refusedFor.has(`${root}\0${output}`)))
      )
        match = convention(root, output) ?? match;
      cache.set(key, match ?? null);
      return match;
    },
    forReference(parsed: ts.ParsedCommandLine) {
      if (!parsed.options.composite || parsed.options.outFile) return parsed;
      let result = nativeConfigs.get(parsed);
      if (!result) {
        // The IDE redirect always prefers source, even over a real .d.ts.
        // Composite fixes the common root, so removing a built input from the
        // redirect inventory cannot change the remaining output names.
        const fileNames = parsed.fileNames.filter(
          (file) =>
            declaration.test(file) ||
            !declarationsByStem.has(
              posix.basename(file, posix.extname(file)),
            ) ||
            !ts
              .getOutputFileNames(parsed, file, false)
              .some((output) => declaration.test(output) && files.has(output)),
        );
        result =
          fileNames.length === parsed.fileNames.length
            ? parsed
            : { ...parsed, fileNames };
        nativeConfigs.set(parsed, result);
      }
      return result;
    },
  };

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

  function closedCommonRoot(parsed: ts.ParsedCommandLine) {
    if (parsed.options.noResolve) return true;
    // An imported source excluded by the config's file list can still widen
    // tsc's common directory. Every potential emit input must fit the root.
    const inputs = parsed.fileNames.filter((file) => !declaration.test(file));
    if (!inputs.length) return false;
    let root = posix.dirname(inputs[0]!);
    for (const file of inputs)
      while (!below(file, root)) root = posix.dirname(root);
    for (const file of captured.keys()) {
      if (!declaration.test(file) && !below("/" + file, root)) return false;
    }
    if (parsed.options.resolveJsonModule)
      for (const file of files.keys())
        if (file.endsWith(".json") && !below(file, root)) return false;
    return true;
  }

  function tagged(root: string, tag: string) {
    for (const [path, text] of captured)
      if (below("/" + path, root) && text.includes(tag)) return true;
    return false;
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

  /**
   * Whether the compiler is the package's build, so that its own facts
   * decide and no convention applies: a literal tsc build of the package or,
   * for a package without its own build, of an ancestor; or a package config
   * that emits JavaScript without declarations into the output's folder while
   * the package names no bundler (its build leaves no declarations there).
   */
  function compilerDecides(root: string, manifest: Manifest, output: string) {
    if (plainPackages.has(root)) return true;
    const scripts = scriptsOf(manifest);
    if (
      !scripts?.build &&
      [...plainPackages, ...invalidBuildTrees].some((parent) =>
        below(root, parent),
      )
    )
      return true;
    const named =
      JSON.stringify(scripts ?? {}) +
      JSON.stringify(manifest.json.wireit ?? {});
    const bundler =
      conventions.hasConfig(root) ||
      /\b(?:tsup|tsdown|unbuild|rollup|rolldown|vite|esbuild|webpack|api-extractor|dts-bundle-generator|zshy)\b/.test(
        named,
      );
    if (bundler) return false;
    for (const [path, parsed] of parsedConfigs) {
      if (packageOf(path) !== root || parsed.options.noEmit) continue;
      const folder = parsed.options.declarationDir ?? parsed.options.outDir;
      if (
        folder &&
        below(output, folder) &&
        !parsed.options.declaration &&
        !parsed.options.composite
      )
        return true;
    }
    return false;
  }

  /** An assumption-marked route by convention (entry-convention.ts). */
  function convention(root: string, output: string): UnbuiltEntry | undefined {
    const manifest = packages.get(root);
    if (!manifest) return undefined;
    if (compilerDecides(root, manifest, output)) return undefined;
    let route = conventions(root, output, "/" + manifest.path);
    // The package's own compiler configuration under a Wireit wrapper, or
    // beside a declaration roll-up of other entries (the roll-up reads these
    // per-file outputs; this one is not a roll-up output, or the roll-up
    // route above would have answered): that configuration's mapping,
    // under its own assumption.
    if (
      !route &&
      ["wireit-wrapper", "declaration-rollup"].includes(
        refusedFor.get(`${root}\0${output}`) ?? "",
      )
    ) {
      const emitted = find(root, output, false, true);
      if (emitted && typeof emitted === "object")
        route = {
          convention: "wrapped-compiler-emit",
          source: "/" + emitted.source,
          config: "/" + emitted.config,
        };
    }
    if (!route || route === "conflicting") return undefined;
    let source = route.source;
    if (route.convention === "rollup-entry") {
      // The main entry of the roll-up is itself an output: map it by the
      // compiler configuration (its build guards aside: the roll-up is the
      // build) or by the twin and bundler conventions.
      const entry = route.entry!;
      if (files.has(entry)) return undefined;
      const emitted = find(root, entry, false, true);
      if (emitted && typeof emitted === "object") source = "/" + emitted.source;
      else {
        const next = conventions(root, entry, "/" + manifest.path);
        if (!next || next === "conflicting" || !next.source) return undefined;
        source = next.source;
      }
    }
    if (!source) return undefined;
    // A build script that writes this very output replaces it.
    if (excluded(root, manifest, source, output, true)) return undefined;
    // A trimmed roll-up drops declarations by release tag. `@internal` ones
    // are withheld one by one (stripInternal, as for C-25); `@alpha` and
    // `@beta` ones cannot be, so a source tree using them gets no route.
    const trims = route.trims ?? [];
    for (const tag of ["alpha", "beta"] as const)
      if (trims.includes(tag) && tagged(root, "@" + tag)) return undefined;
    // Every compiler configuration that governs the source (its files
    // include it: the package's own, a build config elsewhere, a root
    // config), not only the package's: one with stripInternal withholds.
    // A config of this package whose base was not read: whether it strips
    // internals is unknown, so no convention route (C-46 review).
    if ([...incompleteConfigs].some((path) => packageOf(path) === root))
      return undefined;
    // A package with no config of its own, under an unread config (a root
    // config whose base was not read) that may cover it: unknown too.
    if (
      ![...allConfigs.keys()].some((path) => packageOf(path) === root) &&
      [...incompleteConfigs].some((path) =>
        (root + "/").startsWith(posix.dirname(path).replace(/\/?$/, "/")),
      )
    )
      return undefined;
    const compilerStrips =
      (configs.get(root) ?? []).some(
        ({ parsed }) => parsed.options.stripInternal,
      ) ||
      [...allConfigs.values()].some(
        (parsed) =>
          parsed.options.stripInternal && parsed.fileNames.includes(source),
      );
    const stripInternal =
      (trims.includes("internal") || compilerStrips) && mayStrip(root);
    return {
      proof: route.convention,
      ...(stripInternal && { stripInternal: true as const }),
      build: manifest.path,
      assumed: true,
      config: route.config.slice(1),
      output: output.slice(1),
      source: source.slice(1),
    };
  }

  function find(
    root: string,
    output: string,
    plainOnly: boolean,
    withoutGuards = false,
  ): OutputProof | undefined {
    const manifest = packages.get(root);
    if (!manifest || packageOf(output) !== root) return undefined;
    const stem = posix.basename(output).replace(outputExtension, "");
    const matches: UnbuiltEntry[] = [];
    for (const config of configs.get(root) ?? []) {
      if (plainOnly && config.assumed) continue;
      const { parsed } = config;
      const { options } = parsed;
      const folder = options.declarationDir ?? options.outDir;
      if (!folder || !below(output, folder)) continue;
      if (parsed.errors.length || options.outFile) return false;
      if (!config.byStem) {
        config.byStem = new Map();
        for (const file of parsed.fileNames) {
          if (!inputExtension.test(file) || declaration.test(file)) continue;
          const name = posix.basename(file).replace(inputExtension, "");
          const paths = config.byStem.get(name) ?? [];
          paths.push(file);
          config.byStem.set(name, paths);
        }
      }
      for (const file of config.byStem.get(stem) ?? []) {
        if (!ts.getOutputFileNames(parsed, file, false).includes(output))
          continue;
        if (
          !sourceExtension.test(file) ||
          !captured.has(file.slice(1)) ||
          packageOf(file) !== root ||
          (options.rootDir && !below(file, options.rootDir))
        )
          return false;
        if (!options.rootDir && !options.composite) {
          config.commonRootProven ??= closedCommonRoot(parsed);
          if (!config.commonRootProven) return false;
        }
        // A re-export can pull in a source outside the configured input set.
        const sourceRoot = config.assumed
          ? (options.rootDir ??
            (options.composite ? posix.dirname(config.path) : "/"))
          : "/";
        // Without the build guards (a convention route), stripped declarations
        // are withheld one by one instead (stripInternal on the entry).
        if (options.stripInternal && mayStrip(sourceRoot) && !withoutGuards)
          return false;
        const guard =
          config.assumed && !withoutGuards
            ? excluded(root, manifest, file, output)
            : undefined;
        if (guard) {
          // C-46: another producer than tsc writes this output.
          if (otherProducer.has(guard))
            refusedFor.set(`${root}\0${output}`, guard);
          return false;
        }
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
