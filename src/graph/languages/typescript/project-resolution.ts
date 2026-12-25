// SPDX-License-Identifier: MIT
import { posix } from "node:path";
import ts from "typescript";
import { denoImportSyntax } from "./deno.js";
import type { OutputProof, UnbuiltEntry } from "./workspace-entries.js";
import type { ProjectGroup } from "./project.js";
import type { HostState } from "./project-host.js";
import {
  dependencyFileExists,
  dependencyRealpath,
} from "../../dependency-inputs.js";
import { knownName } from "./known-names.js";
import { workspaceRoute } from "./project-files.js";
import {
  fromVirtual,
  matchesPathAlias,
  relativeSpecifier,
  toVirtual,
} from "./project-paths.js";

/** A lookup through a workspace package link, as a path in its target. */
export function workspaceOutput(
  lookup: string,
  route: { link: string; target: string },
) {
  if (lookup.startsWith(route.link + "/"))
    return posix.join(route.target, lookup.slice(route.link.length));
  if (lookup.startsWith(route.target === "/" ? "/" : route.target + "/"))
    return lookup;
  return undefined;
}

/** A file that an import leads to although the project's settings refuse it. */
export interface WithoutExtension extends ts.ResolvedModuleFull {
  readonly withoutExtension: true;
}
/**
 * The file that a relative import of an ES module means where only its
 * extension is not written. Node refuses it, and so does the compiler; a
 * bundler or a test runner does not. "directory" where a looser lookup leads
 * to a folder's entry, which such an import never means.
 */
export function withItsExtension(
  specifier: string,
  from: string,
  options: ts.CompilerOptions,
  host: ts.ModuleResolutionHost,
): WithoutExtension | "directory" | undefined {
  const resolve = (
    text: string,
    mode?: ts.ResolutionMode,
    lookupHost = host,
  ): ts.ResolvedModuleFull | undefined =>
    ts.resolveModuleName(
      text,
      from,
      options,
      lookupHost,
      undefined,
      undefined,
      mode,
    ).resolvedModule;
  const found = resolve(specifier);
  if (!found) return undefined;
  const candidate = posix.resolve(posix.dirname(from), specifier);
  const withoutDirectory = {
    ...host,
    directoryExists: (name: string) =>
      name !== candidate &&
      name !== candidate + "/" &&
      (host.directoryExists?.(name) ?? true),
  };
  // A looser lookup proves a folder where the import asks for one, or where
  // leaving that folder out changes the answer. An empty one proves nothing.
  if (
    /(?:\/|(?:^|\/)\.\.?)$/.test(specifier) ||
    (host.directoryExists?.(candidate) &&
      resolve(specifier, undefined, withoutDirectory)?.resolvedFileName !==
        found.resolvedFileName)
  )
    return "directory";
  // With rootDirs, a folder's entry and a file in another overlay, asked for
  // with its extension, can be the same path.
  const written = resolve(specifier + found.extension, ts.ModuleKind.ESNext);
  return posix.dirname(found.resolvedFileName) === posix.dirname(candidate) &&
    written?.resolvedFileName === found.resolvedFileName
    ? { ...found, withoutExtension: true }
    : undefined;
}

/** What the compiler keeps of where a name led, by the folder of the file that
 * has it, and for the folders above. */
interface NameCache {
  getFromNonRelativeNameCache: () => undefined;
  getOrCreateCacheForNonRelativeName: () => {
    get: () => undefined;
    set: () => void;
  };
}
/**
 * A cache that keeps an answer for the file's own folder only. For those above
 * the compiler takes it before it looks for a package without types
 * (TypeScript 5.9, `loadModuleFromNearestNodeModulesDirectory`), so that what
 * a name leads to would follow which file asked for it first.
 */
function byFolder<
  T extends ts.ModuleResolutionCache | ts.TypeReferenceDirectiveResolutionCache,
>(cache: T): T {
  const nothing = { get: () => undefined, set: () => undefined };
  const above: NameCache = {
    getFromNonRelativeNameCache: () => undefined,
    getOrCreateCacheForNonRelativeName: () => nothing,
  };
  return Object.assign(cache, above);
}

const compiler = ts as unknown as {
  getResolvePackageJsonExports(options: ts.CompilerOptions): boolean;
};

/**
 * How the code that runs loads a module here, by `import` or by `require`,
 * for the conditions of `exports`: also where this project's settings
 * resolve without them. The compiler's own answer, undefined if it has none.
 */
const loadedBy = (
  source: ts.SourceFile,
  literal: ts.StringLiteralLike,
  options: ts.CompilerOptions,
) =>
  ts.getModeForUsageLocation(source, literal, options) ??
  ts.getModeForUsageLocation(source, literal, {
    ...options,
    moduleResolution: ts.ModuleResolutionKind.Bundler,
  });

/**
 * Module and type reference resolution for a host: Deno import maps, checkout
 * package identities, and unbuilt workspace entries recovered from source.
 */
export function installResolvers(
  state: HostState,
  created: ts.CompilerHost,
  group: ProjectGroup,
): void {
  const {
    fs,
    dependencies,
    deno,
    denoSelfExport,
    entries,
    namedSource,
    builds,
    redirects,
    workspace,
  } = state;
  const { real, fileExists, dependencyPath, physicalWorkspace } = state.access;
  const workspaceRecovery = entries.available && !group.limitations.length;
  const checkoutPackageIds =
    workspace.links.size > 0 || dependencies !== undefined;
  // TypeScript uses (name, version, subpath, peers) to redirect duplicate
  // package files to a single SourceFile. Two checkout packages can share
  // that ID but contain different text and declarations. The resolved
  // snapshot path already supplies the identity of a checkout file.
  const checkoutIdentity = <
    T extends ts.ResolvedModuleFull | ts.ResolvedTypeReferenceDirective,
  >(
    resolved: T | undefined,
  ): T | undefined =>
    resolved?.packageId &&
    resolved.resolvedFileName &&
    fs.files.has(real(resolved.resolvedFileName))
      ? { ...resolved, packageId: undefined }
      : resolved;
  /** With its package's settings on `@internal`: what a build leaves out of
   * its declarations is withheld one by one. */
  const trimmed = (root: string, source: UnbuiltEntry | undefined) =>
    source && entries.strips(root)
      ? { ...source, stripInternal: true as const }
      : source;
  /** The source that a build config states for the entry that is asked for:
   * the first of `outputs`, whatever extension the compiler looks for. */
  function statedSource(outputs: readonly string[]) {
    const stem = (path: string) => path.replace(/(?:\.d)?\.[cm]?[jt]sx?$/, "");
    for (const path of outputs) {
      if (stem(path) !== stem(outputs[0]!)) break;
      const source =
        builds.sourceOf(path) ??
        builds.sourceOf(path.replace(/\.d\.([cm]?)ts$/, ".$1js"));
      if (source) return source;
    }
    return undefined;
  }
  /** The answer for one way to load, or the one both ways give. */
  function eitherWay<T extends { source: string } | ts.ResolvedModuleFull>(
    mode: ts.ResolutionMode,
    answer: (mode: ts.ResolutionMode) => T | undefined,
  ): T | undefined {
    if (mode !== undefined) return answer(mode);
    const [one, other] = [ts.ModuleKind.ESNext, ts.ModuleKind.CommonJS].map(
      (each) => answer(each as ts.ResolutionMode),
    );
    const file = (found: T | undefined) =>
      found &&
      ("source" in found ? toVirtual(found.source) : found.resolvedFileName);
    return file(one) === file(other) ? one : undefined;
  }
  /**
   * A package's own name, imported by a file of the package. Node leads it
   * through the package's `exports`, whatever this project's settings do.
   */
  function ownPackage(
    specifier: string,
    from: string,
    options: ts.CompilerOptions,
    mode: ts.ResolutionMode,
  ): ts.ResolvedModuleFull | UnbuiltEntry | undefined {
    const root = entries.ownPackage(specifier, from);
    if (root === undefined) return undefined;
    const own = ts.resolveModuleName(
      specifier,
      from,
      {
        ...options,
        module: ts.ModuleKind.ESNext,
        moduleResolution: ts.ModuleResolutionKind.Bundler,
      },
      created,
      undefined,
      undefined,
      mode,
    ) as ts.ResolvedModuleWithFailedLookupLocations & {
      failedLookupLocations?: readonly string[];
    };
    const file = own.resolvedModule;
    if (file && fileExists(file.resolvedFileName))
      return checkoutIdentity(file);
    const lookups = own.failedLookupLocations ?? [];
    // The compiler looks for the entry with each extension in turn.
    const stem = (path: string) => path.replace(/(?:\.d)?\.[cm]?[jt]sx?$/, "");
    const outputs = lookups.filter((path) =>
      entries.declaredOutput(root, path),
    );
    const proof = lookups
      .filter((path) => outputs[0] && stem(path) === stem(outputs[0]))
      .map((path) => entries.proof(root, path, false))
      .find((found) => found);
    if (proof === "conflicting") return undefined;
    return (
      proof ||
      trimmed(
        root,
        namedSource(specifier, root, outputs, from, created, mode) ??
          statedSource(outputs),
      )
    );
  }
  if (deno.active || workspaceRecovery || checkoutPackageIds) {
    const cache = byFolder(
      ts.createModuleResolutionCache(
        created.getCurrentDirectory(),
        (name) => name,
        group.options,
      ),
    );
    // With an import map somewhere, no answer is kept for another file, only
    // what the package.json files hold.
    const namesForgotten = () =>
      ts.createModuleResolutionCache(
        created.getCurrentDirectory(),
        (name) => name,
        group.options,
        cache.getPackageJsonInfoCache(),
      );
    created.getModuleResolutionCache = () => cache;
    created.resolveModuleNameLiterals = (
      literals,
      containingFile,
      redirected,
      options,
      source,
    ) =>
      literals.map((literal) => {
        const from = fromVirtual(containingFile);
        const selected = deno.select(literal.text, from ?? ".");
        if (selected === undefined) {
          const target =
            from === undefined ? undefined : denoSelfExport(literal, from);
          if (target !== undefined)
            return {
              resolvedModule: {
                resolvedFileName: toVirtual(target),
                isExternalLibraryImport: false,
                extension: posix.extname(target),
              },
            };
          if (
            from === undefined ||
            !dependencies ||
            !denoImportSyntax(literal) ||
            options.customConditions?.length ||
            redirected?.commandLine.options.customConditions?.length ||
            ts.getModeForUsageLocation(source, literal, options) !==
              ts.ModuleKind.ESNext
          )
            return { resolvedModule: undefined };
          const installed = deno.installedTypeExport(literal.text, from);
          if (
            !installed ||
            !dependencyFileExists(dependencies, installed.runtime) ||
            dependencyRealpath(dependencies, installed.runtime) !==
              installed.runtime
          )
            return { resolvedModule: undefined };
          const result = ts.resolveModuleName(
            literal.text,
            containingFile,
            options,
            created,
            undefined,
            redirected,
            ts.ModuleKind.ESNext,
          );
          const declaration = result.resolvedModule?.resolvedFileName;
          return declaration && real(declaration) === toVirtual(installed.types)
            ? result
            : { resolvedModule: undefined };
        }
        const importingOptions = redirected?.commandLine.options ?? options;
        const mode = ts.getModeForUsageLocation(
          source,
          literal,
          deno.active ? options : importingOptions,
        );
        const resolution = ts.resolveModuleName(
          selected,
          containingFile,
          options,
          created,
          deno.active ? namesForgotten() : cache,
          redirected,
          mode,
        );
        const extended =
          !resolution.resolvedModule &&
          mode === ts.ModuleKind.ESNext &&
          relativeSpecifier(selected) &&
          fs.files.has(real(containingFile))
            ? withItsExtension(selected, containingFile, options, created)
            : undefined;
        if (extended && extended !== "directory")
          return { ...resolution, resolvedModule: extended };
        const resolvedModule = checkoutIdentity(resolution.resolvedModule);
        const result =
          resolvedModule === resolution.resolvedModule
            ? resolution
            : { ...resolution, resolvedModule };
        // The checker uses this flag to diagnose a TypeScript extension in
        // the written literal. A map can supply an extension the literal lacks.
        if (
          selected !== literal.text &&
          result.resolvedModule?.resolvedUsingTsExtension
        )
          result.resolvedModule.resolvedUsingTsExtension = false;
        if (!workspaceRecovery || selected !== literal.text) return result;
        const aliased = matchesPathAlias(
          selected,
          Object.keys(importingOptions.paths ?? {}),
        );
        const loads = loadedBy(source, literal, importingOptions);
        // Settings that do not read `exports` find a file of the package's
        // own that Node does not lead its name to.
        const ownFirst =
          from !== undefined &&
          !aliased &&
          !compiler.getResolvePackageJsonExports(importingOptions) &&
          entries.ownPackage(selected, containingFile) !== undefined;
        const redirect = (proof: UnbuiltEntry): ts.ResolvedModuleFull => {
          const target: ts.ResolvedModuleFull = {
            resolvedFileName: toVirtual(proof.source),
            isExternalLibraryImport: false,
            extension: posix.extname(proof.source),
          };
          let notes = redirects.get(created);
          if (!notes)
            redirects.set(
              created,
              (notes = new Map<ts.ResolvedModuleFull, UnbuiltEntry>()),
            );
          notes.set(target, proof);
          return target;
        };
        const byOwnName = () => {
          const own = eitherWay(loads, (way) =>
            ownPackage(selected, containingFile, options, way),
          );
          return (
            own && {
              ...result,
              resolvedModule: "proof" in own ? redirect(own) : own,
            }
          );
        };
        const ledFirst = ownFirst && byOwnName();
        if (ledFirst) return ledFirst;
        const resolved = result.resolvedModule;
        if (resolved && fileExists(resolved.resolvedFileName)) {
          // A built file that is there leads to its source, as a missing one
          // does; built files among themselves stay as they are.
          const built = real(resolved.resolvedFileName);
          const source =
            fs.files.has(built) &&
            !entries.emittedFrom(containingFile) &&
            entries.emittedFrom(built);
          return source
            ? {
                ...result,
                resolvedModule: {
                  ...resolved,
                  resolvedFileName: toVirtual(source.source),
                  extension: posix.extname(source.source),
                  isExternalLibraryImport: false,
                },
              }
            : result;
        }
        if (resolved && !group.references?.length) return result;
        if (from === undefined) return result;
        const lookups = (
          result as ts.ResolvedModuleWithFailedLookupLocations & {
            failedLookupLocations?: readonly string[];
          }
        ).failedLookupLocations;
        if (!resolved && (aliased || relativeSpecifier(selected))) {
          // A path into an output folder: the compiler's own settings name
          // the source of the first file it looked for that has one.
          for (const lookup of lookups ?? []) {
            const source = entries.emittedFrom(lookup);
            if (source) return { ...result, resolvedModule: redirect(source) };
          }
          for (const lookup of lookups ?? []) {
            const source = builds.sourceOf(lookup);
            if (source) return { ...result, resolvedModule: redirect(source) };
          }
          return result;
        }
        const own = resolved || ownFirst ? undefined : byOwnName();
        if (own) return own;
        const route = workspaceRoute(fs, selected, from, physicalWorkspace);
        if (!route) return result;
        if (resolved) {
          const output = workspaceOutput(resolved.resolvedFileName, route);
          if (!output) return result;
          const proof = entries.proof(route.target, output, true);
          if (proof === "conflicting")
            return {
              ...result,
              resolvedModule: undefined,
              failedLookupLocations: [
                resolved.resolvedFileName,
                ...(lookups ?? []),
              ],
            };
          // Native references already give the checker its source program.
          // Only the plain-build proof earns new unbuilt-entry provenance.
          if (!proof) return result;
          return {
            ...result,
            resolvedModule: redirect({
              ...proof,
              proof: "project-reference",
            }),
          };
        }
        const candidates = new Map<string, OutputProof>();
        const missingOutput = (lookup: string) => {
          // Only failed probes through the selected package link, never a
          // missing paths alias or an unrelated relative import.
          if (!lookup.startsWith(route.link + "/")) return undefined;
          if (
            route.installed &&
            dependencies &&
            dependencyRealpath(dependencies, dependencyPath(lookup)) !==
              undefined
          )
            return undefined;
          return workspaceOutput(lookup, route);
        };
        /** The source the checkout names for this specifier, if one. */
        const named = () => {
          if ([...candidates.values()].includes("conflicting")) return result;
          const outputs = (lookups ?? []).flatMap((lookup) => {
            const output = missingOutput(lookup);
            return output && entries.declaredOutput(route.target, output)
              ? [output]
              : [];
          });
          const source = trimmed(
            route.target,
            eitherWay(loads, (way) =>
              namedSource(
                selected,
                route.target,
                outputs,
                containingFile,
                created,
                way,
              ),
            ) ?? statedSource(outputs),
          );
          return source
            ? { ...result, resolvedModule: redirect(source) }
            : result;
        };
        for (const lookup of lookups ?? []) {
          const output = missingOutput(lookup);
          if (!output) continue;
          const proof = entries.proof(route.target, output, false);
          if (proof !== undefined) candidates.set(lookup, proof);
        }
        if (
          ![...candidates.values()].some((proof) => typeof proof === "object")
        )
          return named();
        // Expose missing explicit entries to the retry even when we have no
        // source for them. A later condition cannot displace the selected
        // declaration entry merely because the latter has no proof.
        // A source-extension probe (`.ts`, `.tsx`) of a proven declaration
        // candidate's own stem is the compiler trying extensions on one
        // pattern target (`./dist/*` with `api/Page.js`), not another
        // entry (C-46): it must not take that candidate's place.
        const stem = (path: string) =>
          path.replace(/\.(?:d\.)?[cm]?[jt]sx?$/, "");
        const proven = new Set(
          [...candidates]
            .filter(([, proof]) => typeof proof === "object")
            .map(([lookup]) => stem(lookup)),
        );
        for (const lookup of lookups ?? []) {
          if (candidates.has(lookup)) continue;
          if (
            proven.has(stem(lookup)) &&
            /\.[cm]?tsx?$/.test(lookup) &&
            !/\.d\.[cm]?ts$/.test(lookup)
          )
            continue;
          const output = missingOutput(lookup);
          if (output && entries.explicitEntry(route.target, output))
            candidates.set(lookup, false);
        }
        const directories = new Set<string>();
        for (const lookup of candidates.keys()) {
          for (
            let dir = posix.dirname(lookup);
            dir !== route.link;
            dir = posix.dirname(dir)
          )
            directories.add(dir);
        }
        // Let TypeScript choose the entry and condition in the original
        // mode. The overlay is scoped to this lookup and has no file bodies.
        const retry = ts.resolveModuleName(
          selected,
          containingFile,
          options,
          {
            ...created,
            fileExists: (name) =>
              candidates.has(name) || created.fileExists(name),
            directoryExists: (name) =>
              directories.has(name) || created.directoryExists!(name),
            realpath: (name) =>
              candidates.has(name) ? name : created.realpath!(name),
          },
          undefined,
          redirected,
          mode,
        );
        const chosen = retry.resolvedModule;
        const proof = chosen && candidates.get(chosen.resolvedFileName);
        if (!chosen || !proof || typeof proof !== "object") return named();
        return { ...retry, resolvedModule: redirect(proof) };
      });
    if (!deno.active && !group.references?.length)
      rememberNames(state, created, group, workspaceRecovery);
    if (checkoutPackageIds) {
      const typeCache = byFolder(
        ts.createTypeReferenceDirectiveResolutionCache(
          created.getCurrentDirectory(),
          (name) => created.getCanonicalFileName(name),
          undefined,
          cache.getPackageJsonInfoCache(),
        ),
      );
      const defaultMode = (
        ts as typeof ts & {
          getDefaultResolutionModeForFileWorker: (
            file: ts.SourceFile,
            options: ts.CompilerOptions,
          ) => ts.ResolutionMode;
        }
      ).getDefaultResolutionModeForFileWorker;
      created.resolveTypeReferenceDirectiveReferences = (
        references,
        containingFile,
        redirected,
        options,
        source,
      ) =>
        references.map((reference) => {
          const mode = ts.getModeForFileReference(
            reference,
            source &&
              defaultMode(source, redirected?.commandLine.options ?? options),
          );
          const resolution = ts.resolveTypeReferenceDirective(
            typeof reference === "string" ? reference : reference.fileName,
            containingFile,
            options,
            created,
            redirected,
            typeCache,
            mode,
          );
          const resolvedTypeReferenceDirective = checkoutIdentity(
            resolution.resolvedTypeReferenceDirective,
          );
          return resolvedTypeReferenceDirective ===
            resolution.resolvedTypeReferenceDirective
            ? resolution
            : { ...resolution, resolvedTypeReferenceDirective };
        });
    }
  }
}

/** Makes a host answer a module name from what is known in this process. */
function rememberNames(
  { names, entries, redirects }: HostState,
  created: ts.CompilerHost,
  { directory }: ProjectGroup,
  recovers: boolean,
): void {
  const own = created.resolveModuleNameLiterals!.bind(created);
  created.resolveModuleNameLiterals = (
    literals,
    file,
    redirected,
    options,
    source,
    reused,
  ) => {
    if (redirected)
      return own(literals, file, redirected, options, source, reused);
    // Relative `paths` with nothing to start from start here.
    const from =
      options.paths && !options.baseUrl && !options.pathsBasePath
        ? directory
        : "";
    return literals.map((literal) => {
      const { answer, note } = knownName(
        names,
        {
          options,
          project: `${recovers} ${from} `,
          file,
          name: literal.text,
          modes: `${ts.getModeForUsageLocation(source, literal, options)} ${loadedBy(source, literal, options)}`,
          ofOwnPackage:
            literal.text.startsWith("#") ||
            entries.ownPackage(literal.text, file) !== undefined,
        },
        () => {
          const [answer] = own(
            [literal],
            file,
            redirected,
            options,
            source,
            reused,
          );
          const { resolvedModule } = answer!;
          return {
            answer: answer!,
            note: resolvedModule && redirects.get(created)?.get(resolvedModule),
          };
        },
      );
      if (note) {
        let notes = redirects.get(created);
        if (!notes)
          redirects.set(
            created,
            (notes = new Map<ts.ResolvedModuleFull, UnbuiltEntry>()),
          );
        notes.set(answer.resolvedModule!, note);
      }
      return answer;
    });
  };
}

/** What programs of the same settings resolved: by file, then its names. */
export interface ResolutionMemo {
  readonly modules: ByFile<ts.ResolvedModuleWithFailedLookupLocations>;
  readonly types: ByFile<ts.ResolvedTypeReferenceDirectiveWithFailedLookupLocations>;
}
type ByFile<T> = Map<string, ReadonlyMap<string, readonly T[]>>;

/** The answer for `names` in `file`: the known one, or `ask`'s, kept. */
function once<T>(
  known: ByFile<T>,
  file: string,
  names: readonly string[],
  ask: () => readonly T[],
): readonly T[] {
  const key = JSON.stringify(names);
  const answers = known.get(file);
  let found = answers?.get(key);
  if (!found) {
    found = ask();
    known.set(file, new Map([...(answers ?? []), [key, found]]));
  }
  return found;
}

/** How a host resolves names and type packages: its own way, or else as the
 * compiler does for a host without one. */
export function resolversOf(
  host: ts.CompilerHost,
  group: ProjectGroup,
): Required<
  Pick<
    ts.CompilerHost,
    "resolveModuleNameLiterals" | "resolveTypeReferenceDirectiveReferences"
  >
> {
  const cache = byFolder(
    ts.createModuleResolutionCache(
      host.getCurrentDirectory(),
      (name) => name,
      group.options,
    ),
  );
  return {
    resolveModuleNameLiterals:
      host.resolveModuleNameLiterals?.bind(host) ??
      ((names, file, redirected, options, source) =>
        names.map((name) =>
          ts.resolveModuleName(
            name.text,
            file,
            options,
            host,
            cache,
            redirected,
            ts.getModeForUsageLocation(source, name, options),
          ),
        )),
    resolveTypeReferenceDirectiveReferences:
      host.resolveTypeReferenceDirectiveReferences?.bind(host) ??
      ((names, file, redirected, options, source) =>
        names.map((name) =>
          ts.resolveTypeReferenceDirective(
            typeof name === "string" ? name : name.fileName,
            file,
            options,
            host,
            redirected,
            undefined,
            ts.getModeForFileReference(name, source?.impliedNodeFormat),
          ),
        )),
  };
}

/** Makes a host answer from `memo` what one of the same settings has. */
export function rememberResolutions(
  memo: ResolutionMemo,
  created: ts.CompilerHost,
  group: ProjectGroup,
): void {
  const own = resolversOf(created, group);
  created.resolveModuleNameLiterals = (names, file, ...rest) =>
    once(
      memo.modules,
      file,
      names.map(({ text }) => text),
      () => own.resolveModuleNameLiterals(names, file, ...rest),
    );
  created.resolveTypeReferenceDirectiveReferences = (names, file, ...rest) =>
    once(
      memo.types,
      file,
      names.map((name) => (typeof name === "string" ? name : name.fileName)),
      () => own.resolveTypeReferenceDirectiveReferences(names, file, ...rest),
    );
}
