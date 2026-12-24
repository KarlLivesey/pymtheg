// SPDX-License-Identifier: MIT
// Whether projects of different folders get the same answers from the
// compiler, so that they can share a program (shared-projects.ts). Where a
// module name leads depends on the file that has it (project-resolution.ts).
// Only type packages are looked for from the folder of a project's config, in
// each `node_modules/@types` from there up (TypeScript 5.9
// `getEffectiveTypeRoots`): which there are, where each is, and where a file's
// `/// <reference types>` leads. Each is compared by its answer, an absent
// package's too. A program of such projects asks from the folder of one that
// loads the file, so what it looks for is recorded as each project's own
// program would.
import { posix } from "node:path";
import ts from "typescript";
import type { ProjectGroup, ProjectModel } from "./project.js";
import type { CompilerProgram } from "./project-view.js";

/** What the compiler looks files up with. */
export type LookupHost = ts.ModuleResolutionHost & {
  directoryExists: (path: string) => boolean;
  getDirectories: (path: string) => string[];
};
type TypeDirective = ts.ResolvedTypeReferenceDirectiveWithFailedLookupLocations;

/** The options with the folder the project's type packages are looked for
 * from, which one without a config has no file to say. */
const optionsFrom = ({ options, directory }: ProjectGroup) => ({
  ...options,
  configFilePath: posix.join("/", directory, "tsconfig.json"),
});

/** Where a type package a file names leads from the project's folder. */
export const typeDirective = (
  host: LookupHost,
  group: ProjectGroup,
  name: string,
  file: string,
  mode?: ts.ResolutionMode,
): TypeDirective =>
  ts.resolveTypeReferenceDirective(
    name,
    file,
    optionsFrom(group),
    host,
    undefined,
    undefined,
    mode,
  );
const placeOf = ({ resolvedTypeReferenceDirective }: TypeDirective) => {
  const { resolvedFileName, primary } = resolvedTypeReferenceDirective ?? {};
  return `${resolvedFileName} ${primary}`;
};

/** The type packages the project's program starts with, in its order, and
 * where each is: those the config names, or else every one there is. */
export function typesOf(host: LookupHost, group: ProjectGroup): string {
  const beside = posix.join("/", group.directory, "__inferred type names__.ts");
  return JSON.stringify(
    ts
      .getAutomaticTypeDirectiveNames({ ...optionsFrom(group), types: undefined } as unknown as ts.CompilerOptions, host)
      .map((name) => [name, placeOf(typeDirective(host, group, name, beside))]),
  );
}

/** The folders a project finds packages in. */
export const foldersOf = (model: ProjectModel, { directory }: ProjectGroup) =>
  model.packageFolders(directory).join("\n");

type Asks = ts.SourceFile & {
  imports?: readonly ts.StringLiteral[];
  ambientModuleNames?: readonly string[];
  moduleAugmentations?: readonly (ts.StringLiteral | ts.Identifier)[];
};
export const counts = { members: 0, differ: 0, asked: 0, known: 0 };
const { getResolvedModuleFromModuleSpecifier: _ } = {} as { getResolvedModuleFromModuleSpecifier?: unknown };
void _;

/** Whether every answer in `program` that the project's files ask for is the
 * one the project gets from its own options and folder. */
export function verified(
  program: ts.Program,
  model: ProjectModel,
  group: ProjectGroup,
  files: readonly ts.SourceFile[],
  known: Map<string, string>,
  settings: string,
): boolean {
  counts.members++;
  const compiler = program as CompilerProgram & {
    getResolvedModuleFromModuleSpecifier(name: ts.StringLiteralLike): ts.ResolvedModuleWithFailedLookupLocations | undefined;
    getAutomaticTypeDirectiveResolutions(): ReadonlyMap<string, TypeDirective> & { forEach(f: (r: TypeDirective, name: string) => void): void };
  };
  const host = model.asking(group);
  const folders = foldersOf(model, group);
  const share = process.env.VERIFY !== "all";
  const beside = posix.join("/", group.directory, "__inferred type names__.ts");
  const typesAt = (names: readonly (ts.FileReference | string)[], from: string, source?: ts.SourceFile) =>
    host.resolveTypeReferenceDirectiveReferences
      ? host.resolveTypeReferenceDirectiveReferences(names, from, undefined, group.options, source, undefined)
      : names.map((name) => typeDirective(model.lookups, group, typeof name === "string" ? name : name.fileName, from, source && typeof name !== "string" ? ts.getModeForFileReference(name, source.impliedNodeFormat) : undefined));
  const fail = () => { counts.differ++; return false; };
  const automatic = known.get(`auto ${folders} ${settings}`) ?? (() => { const names = ts.getAutomaticTypeDirectiveNames(group.options, host); const list = typesAt(names, beside).map((each, i) => `${names[i]} ${placeOf(each as TypeDirective)}`).join("|"); if (share) known.set(`auto ${folders} ${settings}`, list); return list; })();
  const has: string[] = [];
  compiler.getAutomaticTypeDirectiveResolutions()?.forEach((each, name) => has.push(`${name} ${placeOf(each)}`));
  if ([...new Set(automatic ? automatic.split("|") : [])].join("|") !== has.join("|")) return fail();
  for (const file of files as readonly Asks[]) {
    const directory = posix.dirname(file.fileName);
    const names = [...(file.imports ?? []), ...(file.moduleAugmentations ?? []).filter((each): each is ts.StringLiteral => ts.isStringLiteral(each))].filter(({ text }) => !ts.isExternalModuleNameRelative(text) && !file.ambientModuleNames?.includes(text));
    const open: ts.StringLiteral[] = [];
    for (const name of names) {
      const led = compiler.getResolvedModuleFromModuleSpecifier(name)?.resolvedModule?.resolvedFileName ?? "";
      const key = `${settings}\0${directory}\0${name.text}\0${ts.getModeForUsageLocation(file, name, group.options)}`;
      const answer = share ? known.get(key) : undefined;
      if (answer === undefined) open.push(name);
      else { counts.known++; if (answer !== led) return fail(); }
    }
    if (open.length) {
      counts.asked += open.length;
      const found = host.resolveModuleNameLiterals!(open, file.fileName, undefined, group.options, file, undefined);
      for (const [i, name] of open.entries()) {
        const to = found[i]!.resolvedModule?.resolvedFileName ?? "";
        if (share) known.set(`${settings}\0${directory}\0${name.text}\0${ts.getModeForUsageLocation(file, name, group.options)}`, to);
        if (to !== (compiler.getResolvedModuleFromModuleSpecifier(name)?.resolvedModule?.resolvedFileName ?? "")) return fail();
      }
    }
    if (file.typeReferenceDirectives.length) {
      const key = `types ${folders}\0${settings}\0${directory}\0${file.impliedNodeFormat}\0${file.typeReferenceDirectives.map((r) => `${r.fileName} ${r.resolutionMode}`).join()}`;
      let mine = share ? known.get(key) : undefined;
      if (mine === undefined) { counts.asked += file.typeReferenceDirectives.length; mine = [...new Set(typesAt(file.typeReferenceDirectives, file.fileName, file).map((each, i) => `${file.typeReferenceDirectives[i]!.fileName} ${placeOf(each as TypeDirective)}`))].sort().join("|"); if (share) known.set(key, mine); }
      const theirs: string[] = [];
      compiler.forEachResolvedTypeReferenceDirective((each, name) => theirs.push(`${name} ${placeOf(each as TypeDirective)}`), file);
      if ([...new Set(theirs)].sort().join("|") !== mine) return fail();
    }
  }
  return true;
}
if (process.env.VCOUNT) process.on("exit", () => counts.members && process.getBuiltinModule("node:fs").appendFileSync(process.env.VCOUNT!, JSON.stringify(counts) + "\n"));
