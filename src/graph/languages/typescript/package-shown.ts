// SPDX-License-Identifier: MIT
// What a package shows its users: the files its package.json names, led from
// the compiler's output to their source by each config's own output names. A
// function shown there has callers this checkout does not hold.
import { posix } from "node:path";
import ts from "typescript";
import type { Manifest } from "./workspace.js";
import { packagePath } from "./workspace-entries-configs.js";

/** `entry`: users see the file's exports. `unknown`: an entry of the package
 * is not led to a source, so any of its files may be behind it. */
export type Shown = "entry" | "unknown" | undefined;

interface Entries {
  files: Set<string>;
  patterns: RegExp[];
  /** Whether some entry has no source here. */
  open: boolean;
  /** Whether some entry imports no other file: a bundle has all it is made
   * of in it. */
  alone: boolean;
}
const code = /\.[cm]?[jt]sx?$/;
const declaration = /\.d\.[cm]?ts$/;
const { getCommonSourceDirectoryOfConfig: commonFolder } = ts as unknown as {
  getCommonSourceDirectoryOfConfig?: (
    parsed: ts.ParsedCommandLine,
    ignoreCase: boolean,
  ) => string;
};
const rootedConfigs = new WeakMap<ts.ParsedCommandLine, ts.ParsedCommandLine>();
/** A config with the folder its outputs are named from written out: the
 * compiler else works it out from the whole file list for each name. */
function rooted(parsed: ts.ParsedCommandLine): ts.ParsedCommandLine {
  const { options } = parsed;
  if (options.rootDir || options.composite || !commonFolder) return parsed;
  let known = rootedConfigs.get(parsed);
  if (!known) {
    const rootDir = commonFolder(parsed, false).replace(/(.)\/$/, "$1");
    known = { ...parsed, options: { ...options, rootDir } };
    rootedConfigs.set(parsed, known);
  }
  return known;
}
const stemOf = (file: string) =>
  posix.basename(file).replace(declaration, "").replace(code, "");

/** For each file of the checkout, whether its package shows it. Read only
 * for a file that exports something it matters for. */
export function shownFiles(
  manifests: readonly Manifest[],
  parsedConfigs: ReadonlyMap<string, ts.ParsedCommandLine>,
  captured: ReadonlyMap<string, string>,
): (path: string) => Shown {
  const packages = new Map(
    manifests.map((manifest) => [posix.dirname("/" + manifest.path), manifest]),
  );
  const packageOf = (file: string) => {
    for (let at = posix.dirname(file); ; at = posix.dirname(at)) {
      const manifest = packages.get(at);
      if (manifest) return { root: at, manifest };
      if (at === "/") return undefined;
    }
  };
  /** Each config's inputs, by file and by name without folder or ending: the
   * compiler is asked for the outputs of few, as it looks at a config's whole
   * list for each. */
  let inputs: Map<string, [ts.ParsedCommandLine, string][]> | undefined;
  const inputsNamed = (name: string) => {
    if (!inputs) {
      inputs = new Map();
      for (const parsed of parsedConfigs.values()) {
        if (parsed.options.noEmit || parsed.options.outFile) continue;
        for (const file of parsed.fileNames) {
          if (!code.test(file) || declaration.test(file)) continue;
          const name = stemOf(file);
          const list = inputs.get(name);
          if (list) list.push([rooted(parsed), file]);
          else inputs.set(name, [[rooted(parsed), file]]);
        }
      }
    }
    return inputs.get(name) ?? [];
  };
  const outputsOf = (parsed: ts.ParsedCommandLine, file: string) => {
    try {
      return ts.getOutputFileNames(parsed, file, false);
    } catch {
      return []; // Not an input the compiler writes anything for.
    }
  };
  const sourcesOf = (output: string) => [
    ...new Set(
      inputsNamed(stemOf(output)).flatMap(([parsed, file]) =>
        outputsOf(parsed, file).includes(output) ? [file] : [],
      ),
    ),
  ];
  const sourceAt = (path: string) =>
    [
      path,
      ...[".js", ".cjs", ".mjs", ".ts", ".tsx", ".jsx"].flatMap((ending) => [
        path + ending,
        `${path}/index${ending}`,
      ]),
      path.replace(/js$/, "ts"),
      path.replace(/js$/, "tsx"),
    ].find((at) => captured.has(at.slice(1)));
  /** The modules beside it that a file imports. */
  const filesImported = (path: string) =>
    ts
      .preProcessFile(captured.get(path.slice(1)) ?? "", true, true)
      .importedFiles.flatMap(({ fileName }) =>
        /^\.{1,2}(?:\/|$)/.test(fileName) &&
        (code.test(fileName) || !posix.extname(fileName))
          ? [posix.join(posix.dirname(path), fileName)]
          : [],
      );
  const outputsFrom = (source: string) =>
    inputsNamed(stemOf(source)).flatMap(([parsed, file]) =>
      file === source ? outputsOf(parsed, file) : [],
    );
  const entries = new Map<string, Entries | undefined>();
  function entriesOf(root: string, { json }: Manifest): Entries | undefined {
    if (entries.has(root)) return entries.get(root);
    const found: Entries = {
      files: new Set(),
      patterns: [],
      open: false,
      alone: false,
    };
    /** The sources a file a user gets is made of. */
    const madeOf = (path: string): readonly string[] => {
      const direct = sourceAt(path);
      if (direct === undefined) return sourcesOf(path);
      // Built output that is checked in shows functions of files it does not
      // name.
      const imports = filesImported(direct);
      if (/\.[cm]?js$/.test(direct) && !imports.length) found.alone = true;
      if (imports.some((at) => !sourceAt(at) && !sourcesOf(at).length))
        found.open = true;
      return [direct];
    };
    /** One entry with its conditions. Each file of it has to be led to its
     * source: one that is not can show anything of the package. */
    const entry = (value: unknown) => {
      const targets: string[] = [];
      const visit = (item: unknown) => {
        if (item && typeof item === "object")
          Object.values(item).forEach(visit);
        else if (typeof item === "string") targets.push(item);
      };
      visit(value);
      const paths = targets
        .flatMap((target) => packagePath(root, target) ?? [])
        .filter((path) => code.test(path) || !posix.extname(path));
      const runs = paths.filter((path) => !declaration.test(path));
      // Declarations that the compiler writes for a source say that the code
      // beside them is made of it. Written by hand they say nothing.
      const said = paths
        .filter((path) => declaration.test(path) && !path.includes("*"))
        .flatMap(sourcesOf);
      for (const source of said) found.files.add(source);
      for (const path of runs.length ? runs : paths) {
        if (said.length && !path.includes("*") && !sourceAt(path)) continue;
        if (path.includes("*")) {
          found.patterns.push(
            new RegExp(
              `^${path
                .split("*")
                .map((part) => part.replace(/[\\^$.*+?()[\]{}|]/g, "\\$&"))
                .join(".*")}$`,
            ),
          );
          continue;
        }
        const sources = declaration.test(path) ? sourcesOf(path) : madeOf(path);
        if (!sources.length) found.open = true;
        for (const source of sources) found.files.add(source);
      }
    };
    const { exports } = json;
    const named = exports && typeof exports === "object";
    if (named && Object.keys(exports).some((key) => key.startsWith(".")))
      Object.values(exports).forEach(entry);
    else if (exports) entry(exports);
    else {
      const main = [
        json.main,
        json.module,
        json.types,
        json.typings,
        json.browser,
      ];
      if (main.some(Boolean)) entry(main);
      else {
        const index = ["js", "cjs", "mjs", "ts", "tsx", "jsx"]
          .map((ending) => `./index.${ending}`)
          .find((at) => captured.has(posix.join(root, at).slice(1)));
        if (index) entry(index);
      }
    }
    if (json.bin) entry(json.bin);
    const any =
      found.files.size || found.patterns.length || found.open
        ? found
        : undefined;
    entries.set(root, any);
    return any;
  }
  const known = new Map<string, Shown>();
  return (path) => {
    if (known.has(path)) return known.get(path);
    const file = "/" + path;
    const owner = packageOf(file);
    const shown = (): Shown => {
      if (!owner || owner.manifest.json.private === true) return undefined;
      const found = entriesOf(owner.root, owner.manifest);
      if (!found) return undefined;
      if (found.files.has(file)) return "entry";
      // A pattern shows only what is published.
      if (found.patterns.length) {
        const published = publishedIn(owner.root, owner.manifest.json.files);
        const seen = [file, ...outputsFrom(file)].filter(
          (at) =>
            !published.length || published.some((pattern) => pattern.test(at)),
        );
        if (seen.some((at) => found.patterns.some((one) => one.test(at))))
          return "entry";
      }
      return found.open || found.alone ? "unknown" : undefined;
    };
    const answer = shown();
    known.set(path, answer);
    return answer;
  };
}

/** The `files` of a package.json as patterns; none: everything. */
function publishedIn(root: string, files: unknown): RegExp[] {
  if (!Array.isArray(files)) return [];
  return files.flatMap((item) => {
    const path =
      typeof item === "string" && !item.startsWith("!")
        ? packagePath(root, item)
        : undefined;
    if (!path) return [];
    const text = path
      .split(/(\*\*\/?|\*)/)
      .map((part) =>
        part.startsWith("**")
          ? ".*"
          : part === "*"
            ? "[^/]*"
            : part.replace(/[\\^$.*+?()[\]{}|]/g, "\\$&"),
      )
      .join("");
    return [new RegExp(`^${text}(?:/.*)?$`)];
  });
}
