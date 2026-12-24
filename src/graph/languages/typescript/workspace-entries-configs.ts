// SPDX-License-Identifier: MIT
/**
 * The compiler configurations that build each workspace package: a literal
 * `tsc` build script and the configs it reaches, or an emitting config the
 * package holds without one (assumed).
 */
import { posix } from "node:path";
import ts from "typescript";
import type { Manifest } from "./workspace.js";

export const below = (file: string, root: string) =>
  file.startsWith(root === "/" ? "/" : root + "/");

export function packagePath(root: string, path: unknown): string | undefined {
  if (
    typeof path !== "string" ||
    posix.isAbsolute(path) ||
    path.includes("\\") ||
    path.split("/").includes("..")
  )
    return undefined;
  const file = posix.join(root, path);
  return below(file, root) && !file.split("/").includes("node_modules")
    ? file
    : undefined;
}

const lifecycle = [
  "prebuild",
  "postbuild",
  "preinstall",
  "install",
  "postinstall",
  "preprepare",
  "prepare",
  "postprepare",
  "prepack",
  "postpack",
  "prepublish",
  "prepublishOnly",
];
export const scriptsOf = ({ json }: Manifest) =>
  json.scripts && typeof json.scripts === "object"
    ? (json.scripts as Record<string, unknown>)
    : undefined;
const hasLifecycle = (scripts: ReturnType<typeof scriptsOf>) =>
  lifecycle.some((name) => {
    const script = scripts?.[name];
    return (
      script !== undefined && (typeof script !== "string" || !!script.trim())
    );
  });
const literalPath = String.raw`(?:"([\w./-]+)"|'([\w./-]+)'|([\w./-]+))`;
const compilerScript = new RegExp(
  String.raw`^(?:(?:rimraf|rm[ \t]+-rf|del)[ \t]+${literalPath}[ \t]*&&[ \t]*)?tsc(?:[ \t]+(-p|--project|-b|--build)(?:[ \t]+${literalPath})?)?$`,
);

/** Recognize a literal invocation. Build code and lifecycle hooks stay inert. */
function plainBuild(root: string, manifest: Manifest) {
  const scripts = scriptsOf(manifest);
  if (typeof scripts?.build !== "string" || hasLifecycle(scripts)) return;
  const match = compilerScript.exec(scripts.build.trim());
  if (!match) return;
  const [, clean1, clean2, clean3, flag, file1, file2, file3] = match;
  const build = flag === "-b" || flag === "--build";
  const target = file1 ?? file2 ?? file3;
  if ((flag && !build && !target) || target?.startsWith("-")) return;
  const config =
    !target || target === "." || target === "./"
      ? posix.join(root, "tsconfig.json")
      : packagePath(root, target);
  if (!config) return;
  const cleanPath = clean1 ?? clean2 ?? clean3;
  const clean = cleanPath && packagePath(root, cleanPath);
  if (cleanPath && (!clean || cleanPath.startsWith("-"))) return;
  return { config, build, clean: clean || undefined };
}

export interface Config {
  path: string;
  parsed: ts.ParsedCommandLine;
  build: string;
  assumed?: true;
}

/** Each package's emitting configs, the packages a literal tsc build
 * decides, and the build trees whose configs did not all read. */
export function packageConfigs(
  packages: ReadonlyMap<string, Manifest>,
  parsedConfigs: ReadonlyMap<string, ts.ParsedCommandLine>,
  files: ReadonlyMap<string, string>,
  packageOf: (file: string) => string | undefined,
) {
  const configs = new Map<string, Config[]>();
  const plainPackages = new Set<string>();
  const invalidBuildTrees = new Set<string>();
  for (const [root, manifest] of packages) {
    const build = plainBuild(root, manifest);
    if (!build) continue;
    plainPackages.add(root);
    const clean = build.clean;
    if (
      clean &&
      [...files.keys()].some((file) => file === clean || below(file, clean))
    )
      continue;
    // tsc -b accepts directories as well as JSON files.
    const configPath = (path: string) =>
      parsedConfigs.has(path) ? path : posix.join(path, "tsconfig.json");
    const pending = new Set([configPath(build.config)]);
    const selected: Config[] = [];
    let valid = true;
    for (const path of pending) {
      const parsed = parsedConfigs.get(path);
      if (
        !parsed ||
        parsed.errors.some(({ code }) => code !== 18003) ||
        !below(path, root)
      ) {
        valid = false;
        break;
      }
      if (build.build)
        for (const ref of parsed.projectReferences ?? [])
          pending.add(ts.resolveProjectReferencePath(ref));
      if (
        !parsed.options.noEmit &&
        (parsed.options.declaration || parsed.options.composite) &&
        parsed.fileNames.length &&
        (parsed.options.outDir || parsed.options.declarationDir)
      )
        selected.push({ path, parsed, build: manifest.path });
    }
    if (!valid) {
      if (build.build) invalidBuildTrees.add(root);
      continue;
    }
    for (const config of selected) {
      const owner = packageOf(config.path);
      if (owner === undefined) continue;
      // A package's own build takes precedence over an ancestor build. A
      // plain build-mode reference can supply proof for a scriptless child.
      if (owner !== root) {
        const child = packages.get(owner)!;
        const scripts = scriptsOf(child);
        if (hasLifecycle(scripts) || scripts?.build !== undefined) continue;
      }
      const list = configs.get(owner) ?? [];
      if (!list.some(({ path }) => path === config.path)) list.push(config);
      configs.set(owner, list);
    }
  }
  for (const [path, parsed] of parsedConfigs) {
    const root = packageOf(path);
    if (
      root === undefined ||
      plainPackages.has(root) ||
      (!scriptsOf(packages.get(root)!)?.build &&
        [...invalidBuildTrees].some((parent) => below(root, parent))) ||
      !(parsed.options.declaration || parsed.options.composite) ||
      !parsed.fileNames.length ||
      (!parsed.options.outDir && !parsed.options.declarationDir)
    )
      continue;
    const list = configs.get(root) ?? [];
    if (list.some((config) => config.path === path)) continue;
    list.push({ path, parsed, build: packages.get(root)!.path, assumed: true });
    configs.set(root, list);
  }
  for (const list of configs.values())
    list.sort(
      (a, b) =>
        Number(!!a.parsed.options.noEmit) - Number(!!b.parsed.options.noEmit),
    );
  return { configs, plainPackages, invalidBuildTrees };
}
