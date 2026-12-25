// SPDX-License-Identifier: MIT
/**
 * The source of a missing build output, where a build config of the package
 * states both in one of its objects:
 *
 * - the output file, beside one source file;
 * - a file name with `[name]`, which the key written beside the source
 *   fills;
 * - the output's folder, where the object names one source and no other file:
 *   the output then has the source's own name.
 *
 * The config is read as text and never run, whatever tool it is for. An
 * object with a computed value where a source could stand states nothing.
 */
import { posix } from "node:path";
import ts from "typescript";
import { toVirtual } from "./project-paths.js";
import { configValues, namesImported } from "./config-values.js";
import type { Manifest } from "./workspace.js";
import type { UnbuiltEntry } from "./workspace-entries.js";
import { below } from "./workspace-entries-configs.js";

const configName = /\.config\.[cm]?[jt]s$/;
const code = /\.[cm]?[jt]sx?$/;
const stem = (path: string) => path.replace(/(?:\.d)?\.[cm]?[jt]sx?$/, "");

/** That a config names a source for an output: a file, or, `anyKind`, any
 * code file of that path without its extension. */
interface Statement {
  readonly config: string;
  readonly output: string;
  readonly anyKind: boolean;
  readonly source: string;
}

/** What all build configs of a package state. */
interface Stated {
  readonly found: readonly Statement[];
  readonly configured: boolean;
  readonly unreadable: boolean;
}

export function buildSources(
  manifests: readonly Manifest[],
  originals: ReadonlyMap<string, string>,
  /** The source that a compiler config writes to a path. */
  emittedFrom: (output: string) => UnbuiltEntry | undefined,
) {
  const packages = new Map(
    manifests.map((manifest) => [
      posix.dirname(toVirtual(manifest.path)),
      manifest,
    ]),
  );
  const read = readerOf(
    [...packages.keys()],
    (root) => packages.get(root)!,
    originals,
    emittedFrom,
  );
  const known = new Map<string, Stated>();

  function packageOf(file: string) {
    for (let dir = posix.dirname(file); ; dir = posix.dirname(dir)) {
      if (packages.has(dir)) return dir;
      if (dir === "/") return undefined;
    }
  }

  function statedBy(root: string): Stated {
    let stated = known.get(root);
    if (!stated) known.set(root, (stated = read.stated(root)));
    return stated;
  }

  /** The source stated for a missing output, if all that state it agree. */
  function sourceOf(output: string): UnbuiltEntry | undefined {
    const root = packageOf(output);
    if (root === undefined || !code.test(output)) return undefined;
    const by = statedBy(root).found.filter((each) =>
      each.anyKind ? each.output === stem(output) : each.output === output,
    );
    const [first] = by;
    return first && by.every(({ source }) => source === first.source)
      ? {
          proof: "build-config",
          build: packages.get(root)!.path,
          assumed: true,
          config: first.config.slice(1),
          output: output.slice(1),
          source: first.source.slice(1),
        }
      : undefined;
  }
  /** Whether the build configs stated something else while a file had
   * another text: they lead names of every package. */
  function statedOtherwise(file: string, before: string): boolean {
    const path = toVirtual(file);
    const roots = read.readFrom(path);
    if (!roots.length) return false;
    const earlier = readerOf(
      roots,
      (root) => packages.get(root)!,
      new Map(originals).set(file, before),
      emittedFrom,
    );
    return roots.some(
      (root) =>
        JSON.stringify(statedBy(root)) !== JSON.stringify(earlier.stated(root)),
    );
  }
  return {
    sourceOf,
    /** Why the package in this folder has no source for an entry, if it has
     * a build config that could have stated it. */
    reason(root: string) {
      if (!packages.has(root)) return undefined;
      const { configured, unreadable } = statedBy(root);
      return unreadable
        ? "workspace-build-config-unreadable"
        : configured
          ? "workspace-entry-source-not-stated"
          : undefined;
    },
    statedOtherwise,
  };
}

/** Reads what the build configs of some packages state. */
function readerOf(
  roots: readonly string[],
  manifestOf: (root: string) => Manifest,
  originals: ReadonlyMap<string, string>,
  emittedFrom: (output: string) => UnbuiltEntry | undefined,
) {
  const has = (path: string) => originals.has(path.slice(1));
  const textOf = (path: string) => originals.get(path.slice(1))!;
  const values = configValues(has, textOf);
  let named: Map<string, string[]> | undefined;
  /** The `*.config.*` files in a folder. */
  function namedIn(folder: string): readonly string[] {
    if (!named) {
      named = new Map(roots.map((root) => [root, []]));
      for (const file of originals.keys())
        if (configName.test(file))
          named.get(posix.dirname("/" + file))?.push("/" + file);
    }
    return named.get(folder) ?? [];
  }

  /** A package's build configs: `*.config.*` in its folder, and the files of
   * it that its scripts name. */
  function configsOf(root: string) {
    const found = new Set(namedIn(root));
    const pending: unknown[] = [manifestOf(root).json];
    for (const value of pending)
      if (value && typeof value === "object")
        pending.push(...(Object.values(value) as unknown[]));
      else if (typeof value === "string" && value.includes(" "))
        for (const word of value.split(/\s+/)) {
          // The script may have changed the folder before.
          const path = posix.join(root, word.replace(/^(?:\.\.?\/)+/, ""));
          if (code.test(word) && has(path)) found.add(path);
        }
    return found;
  }

  /** What the build configs of a package state. One that cannot be read,
   * whatever stands in it, states nothing: it must never stop an index. */
  function stated(root: string): Stated {
    const found: Statement[] = [];
    let unreadable = false;
    const configs = configsOf(root);
    for (const config of configs)
      try {
        for (const object of values.objectsOf(config))
          for (const each of statedIn(root, object))
            found.push({ config, ...each });
      } catch {
        unreadable = true;
      }
    return { found, configured: configs.size > 0, unreadable };
  }

  /** The packages with a config that is this file or may take a name from
   * it, through others too. */
  function readFrom(path: string): string[] {
    return roots.filter((root) => {
      const files = configsOf(root);
      for (const file of files) {
        if (file === path) return true;
        for (const other of namesImported(file, textOf(file)))
          if (has(other)) files.add(other);
      }
      return false;
    });
  }

  function statedIn(root: string, object: ts.ObjectLiteralExpression) {
    const names = namesOf(root, object);
    if (!names) return [];
    const { sources, outputs, folders, patterns, others } = names;
    const found: Omit<Statement, "config">[] = [];
    const [only, ...more] = new Set(sources.map(({ source }) => source));
    if (only && !more.length)
      for (const output of outputs)
        found.push({ output, anyKind: false, source: only });
    for (const pattern of patterns)
      for (const { key, source } of sources)
        if (key !== undefined)
          for (const folder of [root, ...folders])
            found.push({
              output: posix.resolve(folder, pattern.replaceAll("[name]", key)),
              anyKind: false,
              source,
            });
    if (
      sources.length === 1 &&
      !outputs.length &&
      !patterns.length &&
      !others &&
      !folders.some((folder) => below(only!, folder))
    )
      for (const folder of folders)
        found.push({
          output: posix.join(folder, stem(posix.basename(only!))),
          anyKind: true,
          source: only!,
        });
    return found;
  }

  /** The files and folders that one object names, in its own objects and
   * lists too; undefined where a source could stand that is not told. */
  function namesOf(root: string, object: ts.ObjectLiteralExpression) {
    /** Each source with the key that stands beside it, if one does. */
    const sources: { key: string | undefined; source: string }[] = [];
    const outputs: string[] = [];
    /** Those that a property has alone, not in a list. */
    const folders: string[] = [];
    const patterns: string[] = [];
    /** Something else names a file, or could: a function. */
    let others = false;
    const seen = new Set<ts.Node>();

    /** The source that a path is, by itself or as what a compiler wrote. */
    const sourceAt = (path: string) => {
      const file = posix.resolve(root, path);
      if (!code.test(file) || !below(file, root)) return undefined;
      const emitted = has(file) ? undefined : emittedFrom(file);
      return has(file) ? file : emitted && "/" + emitted.source;
    };
    /** False where the path is a source's that is not told. */
    const add = (path: string, key?: string, listed = false): boolean => {
      const file = posix.resolve(root, path);
      if (path.includes("[")) {
        patterns.push(path);
        return true;
      }
      if (!code.test(path)) {
        if (!listed) folders.push(file);
        // A source can be named without its extension.
        return !kinds.some((kind) => has(file + kind));
      }
      if (/[*{]/.test(path) || !below(file, root)) return false;
      const source = sourceAt(path);
      if (source) sources.push({ key, source });
      else outputs.push(file);
      return true;
    };
    const objectAt = (value: ts.ObjectLiteralExpression): boolean => {
      const properties = values.propertiesOf(value);
      if (!properties) return false;
      const all = [...properties];
      // Beside an output it is told what the object is about.
      const output = all.some(([, node]) => {
        const path = values.pathOf(node);
        return path !== undefined && code.test(path) && !sourceAt(path);
      });
      return all.every(
        ([key, node]) =>
          (writtenOut(node) || (value !== object && output)) &&
          at(node, value === object ? undefined : key),
      );
    };
    const listAt = ({ elements }: ts.ArrayLiteralExpression): boolean => {
      const paths = elements.map((item) => values.pathOf(item));
      // What stands in a list with a source is one too.
      return paths.some((path) => path !== undefined && sourceAt(path))
        ? paths.every(
            (path) =>
              path !== undefined &&
              sourceAt(path) !== undefined &&
              add(path, undefined, true),
          )
        : elements.every((item, index) =>
            paths[index] === undefined
              ? at(ts.isSpreadElement(item) ? item.expression : item)
              : add(paths[index], undefined, true),
          );
    };
    /** `key` is what an object inside the config's own writes for a value. */
    const at = (node: ts.Node, key?: string): boolean => {
      const path = values.pathOf(node);
      if (path !== undefined) return add(path, key);
      const value = ts.isIdentifier(node) ? values.valueOf(node) : node;
      if (!value || seen.has(value)) return true;
      seen.add(value);
      if (ts.isObjectLiteralExpression(value)) return objectAt(value);
      if (ts.isArrayLiteralExpression(value)) return listAt(value);
      if (ts.isFunctionLike(value)) others = true;
      return true;
    };
    return at(object)
      ? { sources, outputs, folders, patterns, others }
      : undefined;
  }

  /** Whether a value is written out, a function, or a yes or no: nothing
   * computed that could be the source. */
  function writtenOut(node: ts.Node): boolean {
    if (values.pathOf(node) !== undefined) return true;
    const value = ts.isIdentifier(node) ? values.valueOf(node) : node;
    return (
      !!value &&
      (isYesOrNo(value) ||
        ts.isObjectLiteralExpression(value) ||
        ts.isArrayLiteralExpression(value) ||
        ts.isFunctionLike(value) ||
        ts.isLiteralExpression(value) ||
        WRITTEN.has(value.kind))
    );
  }
  return { stated, readFrom };
}

const kinds = ["", "/index"].flatMap((name) =>
  ["ts", "tsx", "mts", "cts", "js", "jsx", "mjs", "cjs"].map(
    (kind) => `${name}.${kind}`,
  ),
);
const WRITTEN = new Set([
  ts.SyntaxKind.TrueKeyword,
  ts.SyntaxKind.FalseKeyword,
  ts.SyntaxKind.NullKeyword,
]);
const COMPARED = new Set([
  ts.SyntaxKind.EqualsEqualsToken,
  ts.SyntaxKind.EqualsEqualsEqualsToken,
  ts.SyntaxKind.ExclamationEqualsToken,
  ts.SyntaxKind.ExclamationEqualsEqualsToken,
]);
const isYesOrNo = (node: ts.Node) =>
  (ts.isPrefixUnaryExpression(node) &&
    node.operator === ts.SyntaxKind.ExclamationToken) ||
  (ts.isBinaryExpression(node) && COMPARED.has(node.operatorToken.kind));
