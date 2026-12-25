// SPDX-License-Identifier: MIT
/**
 * The source of a package entry whose output is missing, where a config of
 * the checkout leads the same specifier to it, by `paths` or by a condition
 * of the package's `exports` that it sets.
 */
import { posix } from "node:path";
import ts from "typescript";
import { count } from "../../work.js";
import { matchesPathAlias, toVirtual } from "./project-paths.js";
import type { UnbuiltEntry } from "./workspace-entries.js";
import type { Manifest } from "./workspace.js";
import { below } from "./workspace-entries-configs.js";

const declaration = /\.d\.(?:ts|mts|cts)$/;
const extension = /(?:\.d)?\.[cm]?[jt]sx?$/;
/**
 * Whether an output and a source have one path, but for the folder of each
 * (`dist/query/index.d.mts`, `src/query/index.ts`). A config can name another
 * implementation; that has another path.
 */
function samePath(root: string, output: string, source: string) {
  const within = (file: string) => {
    const path = posix.relative(root, file).replace(extension, "");
    return [path, path.slice(path.indexOf("/") + 1)];
  };
  const outputs = within(output);
  return within(source).some((path) => outputs.includes(path));
}

interface Leading {
  readonly config: string;
  /** Where its aliases are read from. */
  readonly folder: string;
  readonly options: ts.CompilerOptions;
  /** What it says beside its aliases, as text. */
  readonly says: string;
}
/** The options that decide where a module name leads. */
const resolving = (
  ts as unknown as {
    optionDeclarations: { name: string; affectsModuleResolution?: true }[];
  }
).optionDeclarations
  .filter((option) => option.affectsModuleResolution && option.name !== "paths")
  .map(({ name }) => name);

/**
 * The configs that can lead a package name elsewhere: by each alias they
 * have, and by conditions. Of those that say the same, one: all that extend
 * one base do.
 */
function leadingConfigs(
  parsedConfigs: ReadonlyMap<string, ts.ParsedCommandLine>,
) {
  const byAlias = new Map<string, Leading[]>();
  const byConditions = new Map<string, Leading>();
  const known = new Set<string>();
  for (const [config, { options }] of parsedConfigs) {
    const { baseUrl, pathsBasePath, paths, customConditions } = options;
    if (!paths && !customConditions?.length) continue;
    const folder =
      baseUrl ??
      (typeof pathsBasePath === "string"
        ? pathsBasePath
        : posix.dirname(config));
    const says = JSON.stringify(resolving.map((name) => options[name] ?? null));
    if (customConditions?.length && !byConditions.has(says)) {
      const others = { ...options };
      delete others.paths;
      byConditions.set(says, { config, folder, options: others, says });
    }
    const all = JSON.stringify([folder, says, paths]);
    if (!paths || known.has(all)) continue;
    known.add(all);
    for (const alias of Object.keys(paths))
      byAlias.set(alias, [
        ...(byAlias.get(alias) ?? []),
        { config, folder, options, says },
      ]);
  }
  /** Those with an alias for this name, one of each that lead it alike. */
  return (specifier: string) => {
    const found = new Map<string, { mapped: boolean; leading: Leading }>();
    for (const [alias, configs] of byAlias) {
      if (!matchesPathAlias(specifier, [alias])) continue;
      for (const leading of configs) {
        const { folder, says } = leading;
        const paths = Object.entries(leading.options.paths!).filter(([each]) =>
          matchesPathAlias(specifier, [each]),
        );
        const key = JSON.stringify([folder, says, paths]);
        if (!found.has(key)) found.set(key, { mapped: true, leading });
      }
    }
    for (const [says, leading] of byConditions)
      found.set(says, { mapped: false, leading });
    return [...found.values()];
  };
}

export function namedSources(
  parsedConfigs: ReadonlyMap<string, ts.ParsedCommandLine>,
  workspaceManifests: readonly Manifest[],
  originals: ReadonlyMap<string, string>,
) {
  const manifests = new Map(
    workspaceManifests.map(({ path }) => [
      posix.dirname(toVirtual(path)),
      path,
    ]),
  );
  const ownNames = new Map(
    workspaceManifests.map(({ path, json }) => [
      posix.dirname(toVirtual(path)),
      json.name,
    ]),
  );
  const leadingFor = leadingConfigs(parsedConfigs);
  const known = new Map<string, readonly [string, string] | null>();
  /** The one source named for `specifier`, and the file that names it. */
  function namedFor(
    specifier: string,
    root: string,
    from: string,
    host: ts.ModuleResolutionHost,
    mode: ts.ResolutionMode,
  ) {
    const key = `${root}\0${specifier}\0${mode}`;
    const before = known.get(key);
    if (before !== undefined) return before;
    // Conditions are read in the package's own `exports`, which its files
    // reach by its name, whatever name it is linked under. Asked from the file
    // that came first, that one's link would be recorded, another in each run:
    // so is only a package without a name.
    const own = ownNames.get(root);
    const [inside, asked] =
      typeof own === "string"
        ? [
            posix.join(root, "index.ts"),
            specifier.replace(/^(?:@[^/]+\/)?[^/]+/, () => own),
          ]
        : [from, specifier];
    const named = new Map<string, string>();
    for (const { mapped, leading } of leadingFor(specifier)) {
      const { config, folder, options } = leading;
      count("typescript.namedSources");
      const file = ts.resolveModuleName(
        mapped ? specifier : asked,
        mapped ? posix.join(folder, "index.ts") : inside,
        options,
        host,
        undefined,
        undefined,
        mode,
      ).resolvedModule?.resolvedFileName;
      const source = file && (host.realpath?.(file) ?? file);
      if (
        source &&
        !declaration.test(source) &&
        below(source, root) &&
        originals.has(source.slice(1)) &&
        !named.has(source)
      )
        named.set(source, config);
    }
    const [only, ...others] = named;
    const found = only && !others.length ? only : null;
    known.set(key, found);
    return found;
  }

  /** Its source, if any of the missing `outputs` can be made of it. */
  return (
    specifier: string,
    root: string,
    outputs: readonly string[],
    from: string,
    host: ts.ModuleResolutionHost,
    mode: ts.ResolutionMode,
  ): UnbuiltEntry | undefined => {
    const [source, by] = namedFor(specifier, root, from, host, mode) ?? [];
    const output =
      source && outputs.find((path) => samePath(root, path, source));
    return output
      ? {
          proof: "named-source",
          build: manifests.get(root) ?? by!.slice(1),
          assumed: true,
          config: by!.slice(1),
          output: output.slice(1),
          source: source.slice(1),
        }
      : undefined;
  };
}
