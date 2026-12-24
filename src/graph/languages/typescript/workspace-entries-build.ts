// SPDX-License-Identifier: MIT
/**
 * The source of a missing build output, by the plain values of a build
 * config: the text of its strings, whatever tool reads them. Nothing in it is
 * run, and no key or tool is known by name.
 */
import { posix } from "node:path";
import ts from "typescript";
import { toVirtual } from "./project-paths.js";
import type { Manifest } from "./workspace.js";
import type { UnbuiltEntry } from "./workspace-entries.js";
import { samePath } from "./workspace-entries-named.js";
import { below } from "./workspace-entries-configs.js";

const configName = /\.config\.[cm]?[jt]s$/;
const code = /(?<!\.d)\.[cm]?[jt]sx?$/;
const stem = (path: string) => path.replace(/(?:\.d)?\.[cm]?[jt]sx?$/, "");

/** What one build config names. */
interface Named {
  readonly config: string;
  readonly sources: ReadonlySet<string>;
  readonly outputs: ReadonlySet<string>;
}

export function buildSources(
  manifests: readonly Manifest[],
  originals: ReadonlyMap<string, string>,
  /** The source a compiler config writes to a path, as far as it says. */
  emittedFrom: (output: string) => string | undefined,
) {
  const packages = new Map(
    manifests.map((manifest) => [
      posix.dirname(toVirtual(manifest.path)),
      manifest,
    ]),
  );
  const packageOf = (file: string) => {
    for (let dir = posix.dirname(file); ; dir = posix.dirname(dir)) {
      if (packages.has(dir)) return dir;
      if (dir === "/") return undefined;
    }
  };
  const has = (path: string) => originals.has(path.slice(1));
  const known = new Map<string, readonly Named[]>();

  /** The config files in a package's folder, and those its manifest names. */
  function configsOf(root: string) {
    const found = new Set<string>();
    for (const file of originals.keys())
      if (configName.test(file) && posix.dirname("/" + file) === root)
        found.add("/" + file);
    const pending: unknown[] = [packages.get(root)!.json];
    for (const value of pending)
      if (value && typeof value === "object")
        pending.push(...(Object.values(value) as unknown[]));
      else if (typeof value === "string")
        for (const word of value.split(/\s+/)) {
          // Wherever the command runs, the file is one of this package.
          const path = posix.join(root, word.replace(/^(?:\.\.?\/)+/, ""));
          if (configName.test(word) && has(path)) found.add(path);
        }
    return found;
  }

  function read(root: string, config: string): Named {
    const sources = new Set<string>();
    const outputs = new Set<string>();
    const files = new Set([config]);
    for (const file of files) {
      const tree = ts.createSourceFile(
        file,
        originals.get(file.slice(1))!,
        ts.ScriptTarget.Latest,
        true,
      );
      const visit = (node: ts.Node): void => {
        if (ts.isImportDeclaration(node)) {
          const from = (node.moduleSpecifier as ts.StringLiteral).text;
          const path = posix.join(posix.dirname(file), from);
          if (/^\.\.?\//.test(from) && configName.test(path) && has(path))
            files.add(path);
          return;
        }
        if (ts.isStringLiteralLike(node) && code.test(node.text)) {
          // A path is from the package, or from the file that names it.
          const paths = [root, posix.dirname(file)]
            .map((folder) => posix.join(folder, node.text))
            .filter((path) => below(path, root));
          const source =
            paths.find(has) ?? paths.map(emittedFrom).find((path) => path);
          if (source) sources.add(source);
          else for (const path of paths) outputs.add(path);
        }
        ts.forEachChild(node, visit);
      };
      visit(tree);
    }
    return { config, sources, outputs };
  }

  return (output: string): UnbuiltEntry | undefined => {
    const root = packageOf(output);
    if (root === undefined) return undefined;
    let configs = known.get(root);
    if (!configs)
      known.set(
        root,
        (configs = [...configsOf(root)].map((config) => read(root, config))),
      );
    const one = (found: readonly (readonly [string, string])[]) =>
      new Set(found.map(([source]) => source)).size === 1
        ? found[0]
        : undefined;
    const pairs = (each: Named, sources: Iterable<string>) =>
      [...sources].map((source) => [source, each.config] as const);
    const found =
      one(
        configs.flatMap((each) =>
          pairs(
            each,
            [...each.sources].filter((path) => samePath(root, output, path)),
          ),
        ),
      ) ??
      one(
        configs
          .filter((each) =>
            [...each.outputs].some((path) => stem(path) === stem(output)),
          )
          .flatMap((each) => pairs(each, each.sources)),
      );
    return (
      found && {
        proof: "build-config",
        build: found[1].slice(1),
        assumed: true,
        config: found[1].slice(1),
        output: output.slice(1),
        source: found[0].slice(1),
      }
    );
  };
}
