// SPDX-License-Identifier: MIT
// A manifest's build targets: its library, binaries, examples, tests,
// benches and build script, each a crate root with its dependencies.
import { posix as p } from "node:path";
import { table, type TomlTable, type TomlValue } from "./toml.js";
import type { Crate, Dependency, Edition } from "./cargo.js";
import { defaultString, edition, type ManifestDoc } from "./cargo-manifest.js";
import type { CrateKnowledge } from "./cargo-dependencies.js";

export type TargetScope = {
  doc: ManifestDoc;
  value: TomlTable;
  pkg: TomlTable;
  /** The package name. */
  name: string;
  /** The captured source paths. */
  paths: Set<string>;
  workspace: { doc?: ManifestDoc | undefined; known: boolean };
  pkgEdition: Edition | null;
  rustVersionMinor: number;
  knowledge: CrateKnowledge;
  maps: { normal: Map<string, string>; build: Map<string, string> };
  edges: readonly Dependency[];
};

/** Add each of the manifest's targets whose root is captured to `roots`. */
export function crateTargets(roots: Crate[], scope: TargetScope): void {
  const {
    doc,
    value,
    pkg,
    name,
    paths,
    workspace,
    pkgEdition,
    rustVersionMinor,
    knowledge,
    maps,
    edges,
  } = scope;
  const lib = table(value.lib),
    libPath =
      value.lib === undefined || lib
        ? defaultString(lib, "path", "src/lib.rs")
        : undefined;
  const libName = defaultString(lib, "name", name)?.replace(/-/g, "_");
  const add = (
    path: string | undefined,
    targetName: string | undefined,
    kind: Crate["kind"],
    targetEdition: TomlValue | undefined = undefined,
    implicitBinNameClaimed = false,
  ) => {
    if (path === undefined || targetName === undefined) return;
    const root = p.join(doc.dir, path);
    if (!paths.has(root)) return;
    const existing = roots.find((r) => r.root === root);
    if (existing) {
      existing.rootUnverified = true;
      return;
    }
    const deps = new Map(kind === "build" ? maps.build : maps.normal);
    if (kind !== "lib" && kind !== "build" && libName !== undefined)
      deps.set(libName, doc.path);
    roots.push({
      root,
      name: targetName.replace(/-/g, "_"),
      kind,
      manifest: doc.path,
      ...(implicitBinNameClaimed || p.isAbsolute(path)
        ? { rootUnverified: true }
        : {}),
      workspace: workspace.known ? (workspace.doc?.path ?? null) : null,
      edition:
        targetEdition === undefined ? pkgEdition : edition(targetEdition),
      ...(Number.isSafeInteger(rustVersionMinor) ? { rustVersionMinor } : {}),
      dependencyGraphKnown: knowledge.known,
      libraryDependencyGraphKnown: knowledge.libraryKnown,
      ...(kind === "lib" && lib?.["proc-macro"] === true
        ? { procMacro: true }
        : {}),
      deps,
      dependencies: [
        ...edges
          .filter((e) =>
            kind === "build" ? e.kind === "build" : e.kind !== "build",
          )
          .map((e) => ({
            ...e,
            conditions: [
              ...e.conditions,
              ...(e.kind === "dev" &&
              !["test", "example", "bench"].includes(kind)
                ? ["test"]
                : []),
            ],
          })),
        ...(kind !== "lib" && kind !== "build" && libName !== undefined
          ? [
              {
                name: libName,
                manifest: doc.path,
                kind: "normal" as const,
                conditions: [],
              },
            ]
          : []),
      ],
    });
  };
  if (
    value.lib !== undefined
      ? !!lib
      : pkg.autolib === undefined || pkg.autolib === true
  )
    add(libPath, libName, "lib", lib?.edition);
  const explicit = new Set<string>();
  // Cargo can redirect an inferred bin by name. Retain existing graph
  // placement, but do not use that inferred root as new presence evidence.
  const explicitBinNames = new Set<string>();
  const unknownTargets = new Set<string>();
  for (const kind of ["bin", "example", "test", "bench"] as const) {
    const entries = value[kind];
    if (
      entries !== undefined &&
      (!Array.isArray(entries) || entries.some((x) => !table(x)))
    ) {
      knowledge.known = false;
      unknownTargets.add(kind);
      continue;
    }
    for (const v of (entries as TomlValue[] | undefined) ?? []) {
      const t = table(v)!,
        targetName = defaultString(t, "name", kind === "bin" ? name : "");
      const dir = {
        bin: "src/bin",
        example: "examples",
        test: "tests",
        bench: "benches",
      }[kind];
      const path = targetName
        ? defaultString(
            t,
            "path",
            kind === "bin" && targetName === name
              ? "src/main.rs"
              : `${dir}/${targetName}.rs`,
          )
        : undefined;
      if (kind === "bin" && targetName) explicitBinNames.add(targetName);
      if (path) explicit.add(p.join(doc.dir, path));
      if (path === undefined || targetName === undefined) {
        knowledge.known = false;
        unknownTargets.add(kind);
      }
      add(path, targetName || undefined, kind, t.edition);
    }
  }
  for (const [dir, kind, flag] of [
    ["src/bin", "bin", "autobins"],
    ["examples", "example", "autoexamples"],
    ["tests", "test", "autotests"],
    ["benches", "bench", "autobenches"],
  ] as const) {
    if (
      unknownTargets.has(kind) ||
      (pkg[flag] !== undefined && pkg[flag] !== true)
    )
      continue;
    if (kind === "bin" && !explicit.has(p.join(doc.dir, "src/main.rs")))
      add("src/main.rs", name, "bin", undefined, explicitBinNames.has(name));
    const prefix = p.join(doc.dir, dir) + "/";
    for (const path of paths)
      if (path.startsWith(prefix) && !explicit.has(path)) {
        const relative = path.slice(prefix.length);
        const targetName = /^[^/]+\.rs$/.test(relative)
          ? relative.slice(0, -3)
          : /^[^/]+\/main\.rs$/.test(relative)
            ? relative.split("/")[0]
            : undefined;
        add(
          p.relative(doc.dir, path),
          targetName,
          kind,
          undefined,
          kind === "bin" && !!targetName && explicitBinNames.has(targetName),
        );
      }
  }
  if (pkg.build === undefined || pkg.build === true)
    add("build.rs", "build_script_build", "build");
  else if (typeof pkg.build === "string")
    add(pkg.build, "build_script_build", "build");
  // Late target-shape uncertainty is crate-wide metadata, not a fabricated
  // target. Existing roots remain usable only for facts independent of it.
  for (const crate of roots.filter((c) => c.manifest === doc.path))
    crate.dependencyGraphKnown = knowledge.known;
}
