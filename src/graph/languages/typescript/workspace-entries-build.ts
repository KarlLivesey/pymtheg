// SPDX-License-Identifier: MIT
/**
 * The source of a missing build output, where a build config of the package
 * states both in one of its objects: the output file beside one source file;
 * or the output's folder, with the source of its name. A source is named by
 * the key that the config writes for it, else by its own base name, and a
 * `[name]` in a file name stands for that. The config is read as text and
 * never run, whatever tool it is for; what it computes is not stated.
 */
import { posix } from "node:path";
import ts from "typescript";
import { toVirtual } from "./project-paths.js";
import { configValues } from "./config-values.js";
import type { Manifest } from "./workspace.js";
import type { UnbuiltEntry } from "./workspace-entries.js";
import { below } from "./workspace-entries-configs.js";

const configName = /\.config\.[cm]?[jt]s$/;
const code = /\.[cm]?[jt]sx?$/;
const stem = (path: string) => path.replace(/(?:\.d)?\.[cm]?[jt]sx?$/, "");

/** One object of a build config: the files it names. */
interface Statement {
  readonly config: string;
  readonly sources: ReadonlySet<string>;
  readonly outputs: ReadonlySet<string>;
  /** Folders, and file names in one with `[name]` for the source's. */
  readonly folders: ReadonlySet<string>;
  readonly patterns: ReadonlySet<string>;
  /** The name each source goes by, and the source. */
  readonly named: readonly (readonly [string, string])[];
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
  const has = (path: string) => originals.has(path.slice(1));
  const { valueOf, pathOf, propertiesOf, objectsOf } = configValues(
    has,
    (path) => originals.get(path.slice(1))!,
  );
  const known = new Map<string, Stated>();

  function packageOf(file: string) {
    for (let dir = posix.dirname(file); ; dir = posix.dirname(dir)) {
      if (packages.has(dir)) return dir;
      if (dir === "/") return undefined;
    }
  }

  /** A package's build configs: `*.config.*` in its folder, and the files of
   * it that its scripts name. */
  function configsOf(root: string) {
    const found = new Set<string>();
    for (const file of originals.keys())
      if (configName.test(file) && posix.dirname("/" + file) === root)
        found.add("/" + file);
    const pending: unknown[] = [packages.get(root)!.json];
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

  /** Whether a property's value is written out, a function, or a yes or no:
   * nothing computed that could be the source. */
  function writtenOut(node: ts.Expression): boolean {
    if (pathOf(node) !== undefined) return true;
    const value = ts.isIdentifier(node) ? valueOf(node) : node;
    return (
      !!value &&
      (isYesOrNo(value) ||
        ts.isObjectLiteralExpression(value) ||
        ts.isArrayLiteralExpression(value) ||
        ts.isFunctionLike(value) ||
        ts.isLiteralExpression(value) ||
        value.kind === ts.SyntaxKind.TrueKeyword ||
        value.kind === ts.SyntaxKind.FalseKeyword)
    );
  }

  const COMPARED = new Set([
    ts.SyntaxKind.EqualsEqualsToken,
    ts.SyntaxKind.EqualsEqualsEqualsToken,
    ts.SyntaxKind.ExclamationEqualsToken,
    ts.SyntaxKind.ExclamationEqualsEqualsToken,
  ]);
  const isYesOrNo = (node: ts.Expression) =>
    (ts.isPrefixUnaryExpression(node) &&
      node.operator === ts.SyntaxKind.ExclamationToken) ||
    (ts.isBinaryExpression(node) && COMPARED.has(node.operatorToken.kind));

  /** What one object names, in its own objects and lists too. */
  function statedIn(
    root: string,
    config: string,
    object: ts.ObjectLiteralExpression,
  ): Statement | undefined {
    const properties = propertiesOf(object);
    if (!properties || ![...properties.values()].every(writtenOut))
      return undefined;
    const sources = new Set<string>();
    const outputs = new Set<string>();
    const folders = new Set<string>();
    const patterns = new Set<string>();
    const named: [string, string][] = [];
    const seen = new Set<ts.Node>();
    let open = false;
    const add = (path: string, key: string | undefined) => {
      if (path.includes("[name]")) {
        patterns.add(path);
        return;
      }
      const file = posix.resolve(root, path);
      if (!below(file, root)) return;
      if (!code.test(file)) {
        folders.add(file);
        return;
      }
      // Files that a pattern finds are not named one by one.
      if (/[*{]/.test(path)) open = true;
      const emitted = emittedFrom(file);
      const source = has(file) ? file : emitted && "/" + emitted.source;
      if (!source) outputs.add(file);
      else {
        sources.add(source);
        named.push([key ?? posix.basename(file).replace(code, ""), source]);
      }
    };
    /** `key` is what an object inside the config's own writes for a value. */
    const read = (node: ts.Expression, key?: string) => {
      const path = pathOf(node);
      if (path !== undefined) {
        add(path, key);
        return;
      }
      const value = ts.isIdentifier(node) ? valueOf(node) : node;
      if (!value || seen.has(value)) return;
      seen.add(value);
      if (ts.isObjectLiteralExpression(value)) {
        const inner = propertiesOf(value);
        if (!inner) open = true;
        for (const [name, each] of inner ?? []) read(each, name);
      } else if (ts.isArrayLiteralExpression(value))
        for (const item of value.elements)
          read(ts.isSpreadElement(item) ? item.expression : item);
    };
    for (const each of properties.values()) read(each);
    return open
      ? undefined
      : { config, sources, outputs, folders, patterns, named };
  }

  /** What the build configs of a package state. One that cannot be read,
   * whatever stands in it, states nothing: it must never stop an index. */
  function read(root: string): Stated {
    const found: Statement[] = [];
    let unreadable = false;
    const configs = configsOf(root);
    for (const config of configs)
      try {
        for (const object of objectsOf(config)) {
          const statement = statedIn(root, config, object);
          if (statement) found.push(statement);
        }
      } catch {
        unreadable = true;
      }
    return { found, configured: configs.size > 0, unreadable };
  }
  function statedBy(root: string): Stated {
    let stated = known.get(root);
    if (!stated) known.set(root, (stated = read(root)));
    return stated;
  }

  /** The sources of an object whose names lead to an output, where it names
   * the folder: as they are, or in a file name with `[name]`. */
  function sourcesNamed(root: string, each: Statement, output: string) {
    const found = new Set<string>();
    for (const [name, source] of each.named)
      for (const folder of each.folders)
        if (posix.join(folder, name) === output) found.add(source);
        else
          for (const pattern of each.patterns)
            if (
              posix.join(folder, stem(pattern.replaceAll("[name]", name))) ===
              output
            )
              found.add(source);
    return found;
  }

  /** The source stated for a missing output, if all that state it agree. */
  function sourceOf(output: string): UnbuiltEntry | undefined {
    const root = packageOf(output);
    if (root === undefined || !code.test(output)) return undefined;
    const by: Statement[] = [];
    const sources = new Set<string>();
    for (const each of statedBy(root).found) {
      const found = each.outputs.has(output)
        ? each.sources
        : sourcesNamed(root, each, stem(output));
      if (found.size) by.push(each);
      for (const source of found) sources.add(source);
    }
    const [source] = sources;
    return source && sources.size === 1
      ? {
          proof: "build-config",
          build: packages.get(root)!.path,
          assumed: true,
          config: by[0]!.config.slice(1),
          output: output.slice(1),
          source: source.slice(1),
        }
      : undefined;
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
  };
}
