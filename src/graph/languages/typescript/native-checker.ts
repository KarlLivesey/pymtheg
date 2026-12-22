// SPDX-License-Identifier: MIT
// The native compiler (compiler-process.ts) behind the part of the checker
// extraction asks about names. The 5.9 compiler parses the program's files
// and resolves its modules; the native one is given exactly those files and
// resolutions, is asked by file and position, and each declaration it answers
// is the 5.9 node at that place, which both parse alike. Names are asked a
// file at a time, the rare other questions one by one. A question about a
// type throws `TypeQuestion`: its link is withheld (native-extract.ts).
import { posix } from "node:path";
import ts from "typescript";
import type { Node as NativeNode } from "typescript-native/ast";
import type { Symbol as Native } from "typescript-native/sync";
import type { CompilerProcess } from "./compiler-process.js";
import { fromVirtual, LIB_ROOT, type ProjectGroup } from "./project.js";
import { together, type Outcome, type Walk } from "./together.js";

/** What is asked needs a type: not answered through this checker. */
export class TypeQuestion extends Error {}

type Program59 = ts.Program & {
  getResolvedModuleFromModuleSpecifier(
    specifier: ts.StringLiteralLike,
    source: ts.SourceFile,
  ): { resolvedModule?: ts.ResolvedModuleFull } | undefined;
};
type Source = ts.SourceFile & { imports?: readonly ts.StringLiteralLike[] };

/** Every place a program names a module, with what 5.9 resolved it to. */
function resolutions(program: Program59) {
  const entries = new Map<string, object>();
  for (const source of program.getSourceFiles() as readonly Source[])
    for (const specifier of source.imports ?? []) {
      const resolutionMode = program.getModeForUsageLocation(source, specifier);
      const containingDirectory = posix.dirname(source.fileName);
      const found = program.getResolvedModuleFromModuleSpecifier(
        specifier,
        source,
      )?.resolvedModule?.resolvedFileName;
      entries.set(
        [containingDirectory, specifier.text, resolutionMode].join("\0"),
        {
          moduleName: specifier.text,
          containingDirectory,
          ...(resolutionMode && { resolutionMode }),
          result: found ? { resolvedFileName: found } : {},
        },
      );
    }
  return [...entries.values()];
}

/** The program's files, and the manifests that say what kind of module each is. */
function texts(program: ts.Program, host: ts.CompilerHost) {
  const files = new Map<string, string>();
  const folders = new Set<string>();
  for (const source of program.getSourceFiles()) {
    if (source.fileName.startsWith(`${LIB_ROOT}/`)) continue;
    files.set(source.fileName, source.text);
    for (
      let folder = posix.dirname(source.fileName);
      !folders.has(folder);
      folder = posix.dirname(folder)
    ) {
      folders.add(folder);
      const manifest = posix.join(folder, "package.json");
      const text = host.fileExists(manifest) && host.readFile(manifest);
      if (typeof text === "string") files.set(manifest, text);
    }
  }
  return files;
}

/** The native library's files, parsed once for every program. */
const library = new Map<string, ts.SourceFile>();

/** Each node of a file by its place and kind, made when first asked for. */
const places = new WeakMap<ts.SourceFile, Map<string, ts.Node>>();
function nodeAt(source: ts.SourceFile, at: string): ts.Node | undefined {
  let nodes = places.get(source);
  if (!nodes) {
    const all = (nodes = new Map<string, ts.Node>());
    const visit = (node: ts.Node): void => {
      const place = `${node.pos}:${node.end}:${ts.SyntaxKind[node.kind]}`;
      if (!all.has(place)) all.set(place, node);
      ts.forEachChild(node, visit);
    };
    visit(source);
    places.set(source, all);
  }
  return nodes.get(at);
}

const answer = <T>(outcome: Outcome<T>): T => {
  if ("error" in outcome) throw outcome.error;
  return outcome.value;
};

/**
 * The native compiler's answers about `program`, as the checker extraction
 * reads. `release` lets the native compiler drop the program.
 */
export function nativeChecker(
  compiler: CompilerProcess,
  program: ts.Program,
  host: ts.CompilerHost,
  group: ProjectGroup,
): { checker: ts.TypeChecker; release: () => void } {
  const { api, kinds, libraryFolder } = compiler;
  const files = texts(program, host);
  const compilerOptions = program.getCompilerOptions() as never;
  const snapshot = api.createSnapshot({
    fileSystem: compiler.fileSystem(files),
    createPrograms: [
      {
        // Its own search for installed type packages is not ours: each
        // declaration file 5.9 included is named.
        rootFiles: [
          ...new Set([
            ...program.getRootFileNames(),
            ...[...files.keys()].filter(
              (path) =>
                path.includes("/node_modules/") && /\.d\.[cm]?ts$/.test(path),
            ),
          ]),
        ].filter((path) => files.has(path)),
        compilerOptions,
        options: {
          moduleResolver: api.createModuleResolver(compilerOptions, {
            moduleResolutions: {
              fallback: "resolve",
              entries: resolutions(program as Program59) as never,
            },
          }),
        },
      },
    ],
  });
  const native = snapshot.operation.createdPrograms![0]!;
  const project = native.getProject();
  const { checker } = project;
  if (!project) throw Error(`No native program for ${group.config}`);

  /** The path the native compiler knows a file by. */
  const pathOf = (source: ts.SourceFile) =>
    source.fileName.startsWith(`${LIB_ROOT}/`)
      ? `${libraryFolder}/${posix.basename(source.fileName)}`
      : source.fileName;
  const sourceAt = (path: string): ts.SourceFile | undefined => {
    if (posix.dirname(path) !== libraryFolder)
      return program.getSourceFile(path);
    const name = posix.basename(path);
    let source = library.get(name);
    if (!source) {
      source = ts.createSourceFile(
        `${LIB_ROOT}/${name}`,
        compiler.libraryText(name) ?? "",
        ts.ScriptTarget.Latest,
        true,
      );
      library.set(name, source);
    }
    return source;
  };

  const symbols = new Map<Native, ts.Symbol>();
  const natives = new WeakMap<ts.Symbol, Native>();
  function symbolOf(native: Native): ts.Symbol;
  function symbolOf(native: Native | undefined): ts.Symbol | undefined;
  function symbolOf(native: Native | undefined): ts.Symbol | undefined {
    if (!native) return undefined;
    const known = symbols.get(native);
    if (known) return known;
    type Handle = Native["declarations"][number];
    const nodeOf = (handle: Handle): ts.Declaration | undefined => {
      const source = sourceAt(handle.path);
      const node = source && handle.resolve(project);
      return (
        node &&
        (nodeAt(source, `${node.pos}:${node.end}:${kinds[node.kind]}`) as
          | ts.Declaration
          | undefined)
      );
    };
    let declarations: ts.Declaration[] | undefined;
    const symbol = {
      flags: native.flags,
      escapedName: native.escapedName,
      name: native.name,
      getName: () => native.name,
      get declarations() {
        return (declarations ??= native.declarations.map((handle) => {
          const node = nodeOf(handle);
          // Never a shorter list: a link would seem to have one target.
          if (!node)
            throw new TypeQuestion(
              `No node for a declaration in ${handle.path}`,
            );
          return node;
        }));
      },
      get valueDeclaration() {
        return native.valueDeclaration && nodeOf(native.valueDeclaration);
      },
      get exports() {
        const exports = native.getExports();
        return {
          get: (name: ts.__String) => symbolOf(exports.get(name as never)),
        };
      },
    } as unknown as ts.Symbol;
    symbols.set(native, symbol);
    natives.set(symbol, native);
    return symbol;
  }

  const aliased = new Map<Native, Native>();
  const askAliases = (found: Iterable<Native | undefined>) => {
    const aliases = new Set<Native>();
    for (const symbol of found)
      if (symbol && symbol.flags & ts.SymbolFlags.Alias && !aliased.has(symbol))
        aliases.add(symbol);
    const asked = [...aliases];
    together(
      api,
      asked.map(
        (symbol) => checker.getAliasedSymbol.gen(symbol) as Walk<Native>,
      ),
    ).forEach((outcome, index) => aliased.set(asked[index]!, answer(outcome)));
  };
  const named = new Map<ts.Node, Native | undefined>();
  const asked = new Set<ts.SourceFile>();
  /** Asks for every name of `sources`, and what each import stands for. */
  const askNames = (sources: readonly ts.SourceFile[]) => {
    const names = sources.map((source) => {
      asked.add(source);
      const found: ts.Node[] = [];
      const visit = (node: ts.Node): void => {
        if (ts.isIdentifier(node) || ts.isPrivateIdentifier(node))
          found.push(node);
        ts.forEachChild(node, visit);
      };
      visit(source);
      return found;
    });
    const answers = together(
      api,
      sources.map(
        (source, index) =>
          checker.getSymbolAtPosition.gen(
            pathOf(source),
            names[index]!.map((node) => node.getStart(source)),
          ) as Walk<(Native | undefined)[]>,
      ),
    ).map(answer);
    answers.forEach((found, file) =>
      found.forEach((symbol, index) => named.set(names[file]![index]!, symbol)),
    );
    askAliases(answers.flat());
  };
  const isProject = (source: ts.SourceFile) => {
    const path = fromVirtual(source.fileName);
    return path !== undefined && !path.split("/").includes("node_modules");
  };
  const roots = new Set(group.roots);
  askNames(
    program.getSourceFiles().filter(({ fileName }) => roots.has(fileName)),
  );

  const nativeNodeAt = (node: ts.Node): NativeNode => {
    const place = [node.pos, node.end, ts.SyntaxKind[node.kind]].join(":");
    let found: NativeNode | undefined;
    const visit = (at: NativeNode): void => {
      if (found || at.pos > node.pos || at.end < node.end) return;
      if ([at.pos, at.end, kinds[at.kind]].join(":") === place) found = at;
      else at.forEachChild(visit);
    };
    const source = native.getSourceFile(pathOf(node.getSourceFile()));
    if (source && ts.isSourceFile(node)) return source;
    source?.forEachChild(visit);
    if (!found) throw new TypeQuestion(`No native node at ${place}`);
    return found;
  };
  const nativeOf = (symbol: ts.Symbol) => {
    const found = natives.get(symbol);
    if (!found) throw new TypeQuestion("A symbol of another checker");
    return found;
  };

  const answers: Partial<ts.TypeChecker> = {
    getSymbolAtLocation(node) {
      if (ts.isPropertyAccessExpression(node)) node = node.name;
      else if (ts.isQualifiedName(node)) node = node.right;
      if (named.has(node)) return symbolOf(named.get(node));
      const source = node.getSourceFile();
      const isName = ts.isIdentifier(node) || ts.isPrivateIdentifier(node);
      if (isName && !asked.has(source) && isProject(source)) {
        askNames([source]);
        if (named.has(node)) return symbolOf(named.get(node));
      }
      if (ts.isSourceFile(node))
        return symbolOf(checker.getSymbolOfSourceFile(pathOf(node)));
      // No other expression has one, here as in 5.9.
      if (!ts.isToken(node)) return undefined;
      const symbol = checker.getSymbolAtPosition(
        pathOf(source),
        node.getStart(source),
      );
      named.set(node, symbol);
      return symbolOf(symbol);
    },
    getAliasedSymbol(symbol) {
      const alias = nativeOf(symbol);
      askAliases([alias]);
      return symbolOf(aliased.get(alias) ?? alias);
    },
    getMergedSymbol: (symbol) =>
      symbolOf(checker.getMergedSymbol(nativeOf(symbol))),
    getShorthandAssignmentValueSymbol: (node) =>
      node &&
      symbolOf(checker.getShorthandAssignmentValueSymbol(nativeNodeAt(node))),
    getExportSpecifierLocalTargetSymbol: (node) =>
      symbolOf(checker.getExportSpecifierLocalTargetSymbol(nativeNodeAt(node))),
  };
  // Asked by the module and not in the compiler's published types.
  const internal = {
    getImmediateAliasedSymbol: (symbol: ts.Symbol) =>
      symbolOf(checker.getImmediateAliasedSymbol(nativeOf(symbol))),
    resolveName: (
      name: string,
      location: ts.Node | undefined,
      meaning: ts.SymbolFlags,
      excludeGlobals: boolean,
    ) =>
      symbolOf(
        checker.resolveName(
          name,
          meaning as never,
          location && nativeNodeAt(location),
          excludeGlobals,
        ),
      ),
  };
  return {
    checker: new Proxy({ ...answers, ...internal } as ts.TypeChecker, {
      get: (known, name) =>
        Reflect.get(known, name) ??
        (() => {
          throw new TypeQuestion(String(name));
        }),
    }),
    release: () => snapshot.dispose(),
  };
}
