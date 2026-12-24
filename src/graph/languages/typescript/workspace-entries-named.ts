// SPDX-License-Identifier: MIT
/**
 * The source of a package entry whose output is missing, where a config of
 * the checkout leads the same specifier to it, by `paths` or by a condition
 * of the package's `exports` that it sets.
 */
import { posix } from "node:path";
import ts from "typescript";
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
export function samePath(root: string, output: string, source: string) {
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
    workspaceManifests.map(({ path }) => [
      posix.dirname(toVirtual(path)),
      path,
    ]),
  );
  const leading = [...parsedConfigs].filter(
    ([, { options }]) => options.paths || options.customConditions?.length,
  );
  const known = new Map<string, readonly [string, string] | null>();
  /** The one source named for `specifier`, and the file that names it. */
  function namedFor(
    specifier: string,
    root: string,
    from: string,
    host: ts.ModuleResolutionHost,
  ) {
    const key = `${root}\0${specifier}`;
    const before = known.get(key);
    if (before !== undefined) return before;
    const named = new Map<string, string>();
    for (const [config, { options }] of leading) {
      const { paths, customConditions } = options;
      const mapped = matchesPathAlias(specifier, Object.keys(paths ?? {}));
      if (!mapped && !customConditions?.length) continue;
      const file = ts.resolveModuleName(
        specifier,
        mapped ? posix.join(posix.dirname(config), "index.ts") : from,
        options,
        host,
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
  ): UnbuiltEntry | undefined => {
    const [source, by] = namedFor(specifier, root, from, host) ?? [];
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
