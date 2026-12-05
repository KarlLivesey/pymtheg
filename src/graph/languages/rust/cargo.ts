// SPDX-License-Identifier: MIT
import { posix as p } from "node:path";
import type { ContextFile } from "../../types.js";
import { readToml, table } from "./toml.js";
import { cargoSources } from "./cargo-sources.js";
import { edition, string, workspaceFor } from "./cargo-manifest.js";
import { configOverrides, lockFiles } from "./cargo-lock.js";
import {
  dependencyEdges,
  manifestOverrides,
  type CrateKnowledge,
} from "./cargo-dependencies.js";
import { crateTargets } from "./cargo-targets.js";

export type Edition = "2015" | "2018" | "2021" | "2024";
export interface MacroRegistry {
  implementations: readonly string[];
  registryOnly: boolean;
  /**
   * C-24: no lockfile, a plain registry requirement and no captured override
   * mechanism, so Cargo takes the facade and the packages it depends on from
   * the default registry. Names a root-manifest `[patch]`/`[replace]` entry
   * touches are excluded.
   */
  unlocked?: { excluded: readonly string[] };
  /**
   * C-24: no captured Cargo config in the checkout can replace the facade
   * (`paths`, `[source]`, an unreadable config, or a `[patch]` naming it).
   */
  facade: boolean;
}
export interface Dependency {
  name: string;
  manifest: string;
  kind: "normal" | "dev" | "build";
  conditions: string[];
  packageName?: string;
  registryVersion?: string | undefined;
  registryRequirement?: string;
  /** The lock entry (`name@version`) whose checksum pins this edge's source. */
  sourceKey?: string;
  /** A verified registry edge and its source-checked direct lock dependencies. */
  macroRegistry?: MacroRegistry;
  features?: string[];
  libraryVersion?: string;
  libraryVersionSource?: string;
}
export interface Crate {
  root: string;
  kind: "lib" | "bin" | "example" | "test" | "bench" | "build";
  name: string;
  manifest: string;
  /** The captured target layout does not uniquely establish this root. */
  rootUnverified?: true;
  deps: Map<string, string>;
  workspace: string | null;
  dependencyGraphKnown?: boolean;
  libraryDependencyGraphKnown?: boolean;
  edition?: Edition | null;
  /** The minor component of a declared Rust 1.x minimum. */
  rustVersionMinor?: number;
  procMacro?: boolean;
  dependencies?: Dependency[];
}
/** All manifest syntax is normalized by the TOML reader before Cargo facts are
 * interpreted. Unsupported syntax invalidates the document, not just one line.
 * No recovery, filesystem reads, environment evaluation or Cargo invocation. */
export function crates(
  contexts: readonly Pick<ContextFile, "path" | "status" | "text">[],
  paths: Set<string>,
): Crate[] {
  const docs = contexts
    .filter((c) => p.basename(c.path) === "Cargo.toml")
    .map((c) => ({
      path: c.path,
      dir: p.dirname(c.path),
      value: c.status === "clean" ? readToml(c.text) : null,
    }));
  const byPath = new Map(docs.map((d) => [d.path, d]));
  const directorySource = cargoSources(contexts);
  const config = configOverrides(contexts);
  const lock = lockFiles(contexts);
  const roots: Crate[] = [];
  for (const doc of docs) {
    const value = doc.value,
      pkg = table(value?.package),
      name = string(pkg?.name);
    if (!value || !pkg || !name) continue;
    const workspace = workspaceFor(doc, docs, byPath),
      ws = workspace.known ? table(workspace.doc?.value?.workspace) : undefined;
    const inherited = table(pkg.edition)?.workspace === true;
    const pkgEdition = inherited
      ? table(ws?.package)?.edition === undefined
        ? null
        : edition(table(ws?.package)!.edition)
      : edition(pkg.edition);
    const rawRustVersion = pkg["rust-version"];
    const rustVersion =
      table(rawRustVersion)?.workspace === true
        ? table(ws?.package)?.["rust-version"]
        : rawRustVersion;
    const parsedRustVersion =
      /^1(?:\.(0|[1-9]\d*)(?:\.(?:0|[1-9]\d*))?)?$/.exec(
        string(rustVersion) ?? "",
      );
    const rustVersionMinor = parsedRustVersion
      ? Number(parsedRustVersion[1] ?? 0)
      : NaN;
    // Configs are searched from the invocation directory. When the member
    // and workspace see different directory sources, leave that edge open.
    const memberSource = directorySource(doc.dir);
    const workspaceSource = directorySource(workspace.doc?.dir ?? doc.dir);
    const lockPath = p.join(
      p.dirname(workspace.doc?.path ?? doc.path),
      "Cargo.lock",
    );
    const knowledge: CrateKnowledge = {
      known: workspace.known,
      libraryKnown: workspace.known,
    };
    const overrides = manifestOverrides(doc, workspace.doc, knowledge);
    const { maps, edges } = dependencyEdges({
      doc,
      value,
      name,
      workspace,
      ws,
      docs,
      byPath,
      memberSource,
      workspaceSource,
      lockPath,
      lock,
      overrides,
      config,
      registry: {
        lock,
        lockPath,
        overrides,
        memberSource,
        workspaceSource,
        edges: new Map(),
        closures: new Map(),
      },
      knowledge,
    });
    // Ill-typed dependency/target/override tables cannot silently mean empty.
    if (
      [
        "dependencies",
        "dev-dependencies",
        "build-dependencies",
        "target",
        "patch",
        "replace",
      ].some((k) => value[k] !== undefined && !table(value[k]))
    )
      knowledge.known = knowledge.libraryKnown = false;
    crateTargets(roots, {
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
    });
  }
  return roots;
}
