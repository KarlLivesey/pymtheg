// SPDX-License-Identifier: MIT
/**
 * The source of a package entry whose output is missing, where the checkout
 * names it for the same specifier: a `paths` entry of a config, or another
 * condition in the package's own `exports`.
 */
import { posix } from "node:path";
import ts from "typescript";
import { matchesPathAlias, toVirtual } from "./project-paths.js";
import type { UnbuiltEntry } from "./workspace-entries.js";
import type { Manifest } from "./workspace.js";
import { below } from "./workspace-entries-configs.js";

const declaration = /\.d\.(?:ts|mts|cts)$/;
const extension = /(?:\.d)?\.[cm]?[jt]sx?$/;
/** Conditions of every resolution, which name no other file of their own. */
const usual = new Set(["types", "import", "require", "default"]);

/**
 * Whether an output and a source have one path, but for the folder of each
 * (`dist/query/index.d.mts`, `src/query/index.ts`). A condition or a path can
 * name another implementation; that has another path.
 */
function samePath(root: string, output: string, source: string) {
  const within = (file: string) => {
    const path = posix.relative(root, file).replace(extension, "");
    return [path, path.slice(path.indexOf("/") + 1)];
  };
  const outputs = within(output);
  return within(source).some((path) => outputs.includes(path));
}

export function namedSources(
  parsedConfigs: ReadonlyMap<string, ts.ParsedCommandLine>,
  workspaceManifests: readonly Manifest[],
  originals: ReadonlyMap<string, string>,
) {
  const manifests = new Map(
    workspaceManifests.map((manifest) => [
      posix.dirname(toVirtual(manifest.path)),
      manifest,
    ]),
  );
  const mapping = [...parsedConfigs].filter(
    ([, { options }]) => options.paths && !options.outFile,
  );
  const conditionsOf = new Map<string, string[]>();
  function conditions(root: string) {
    let names = conditionsOf.get(root);
    if (!names) {
      const found = new Set<string>();
      const pending = [manifests.get(root)?.json.exports];
      for (const value of pending)
        if (value && typeof value === "object")
          for (const [key, child] of Object.entries(value)) {
            if (
              !Array.isArray(value) &&
              !key.startsWith(".") &&
              !usual.has(key)
            )
              found.add(key);
            pending.push(child);
          }
      conditionsOf.set(root, (names = [...found]));
    }
    return names;
  }

  /** The one source named for `specifier`, if any of `outputs` can be its. */
  return (
    specifier: string,
    root: string,
    outputs: readonly string[],
    from: string,
    host: ts.ModuleResolutionHost,
  ): UnbuiltEntry | undefined => {
    const named = new Map<string, string>();
    const add = (by: string, at: string, options: ts.CompilerOptions) => {
      const file = ts.resolveModuleName(specifier, at, options, host)
        .resolvedModule?.resolvedFileName;
      const source = file && (host.realpath?.(file) ?? file);
      if (
        source &&
        !declaration.test(source) &&
        below(source, root) &&
        originals.has(source.slice(1)) &&
        !named.has(source)
      )
        named.set(source, by);
    };
    for (const [config, { options }] of mapping)
      if (matchesPathAlias(specifier, Object.keys(options.paths!)))
        add(config, posix.join(posix.dirname(config), "index.ts"), options);
    const manifest = manifests.get(root);
    if (manifest)
      for (const condition of conditions(root))
        add(toVirtual(manifest.path), from, {
          module: ts.ModuleKind.ESNext,
          moduleResolution: ts.ModuleResolutionKind.Bundler,
          customConditions: [condition],
        });
    const [only, ...others] = named;
    if (!only || others.length) return undefined;
    const [source, by] = only;
    const output = outputs.find((path) => samePath(root, path, source));
    return output === undefined
      ? undefined
      : {
          proof: "named-source",
          build: manifest?.path ?? by.slice(1),
          assumed: true,
          config: by.slice(1),
          output: output.slice(1),
          source: source.slice(1),
        };
  };
}
