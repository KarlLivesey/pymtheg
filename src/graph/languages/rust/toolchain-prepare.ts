// SPDX-License-Identifier: MIT
/**
 * C-43: the cheap checks before a run, shared with the warm query's key:
 * the selected manifest, the Cargo configuration the run reads outside the
 * checkout, and the path dependencies captured manifests name.
 */
import { createHash } from "node:crypto";
import {
  closeSync,
  constants,
  existsSync,
  fstatSync,
  lstatSync,
  openSync,
  readdirSync,
  readFileSync,
  readlinkSync,
  realpathSync,
  statSync,
} from "node:fs";
import { dirname, isAbsolute, join, relative, resolve } from "node:path";
import { hashParts, hashPartsOf } from "../../../shared/identity.js";
import { readToml } from "./toml.js";
import type { VerifiedInputs } from "./toolchain-inputs.js";
import {
  type RustInstallation,
  type Unavailable,
} from "./toolchain-install.js";

/**
 * A folder outside the checkout as the key sees it: every file’s path,
 * size and time, and the content hash of its Rust and Cargo files, as the
 * checkout’s own files enter the key. `target/` and `.git` are skipped; a
 * symbolic link is recorded by where it points, never followed.
 */
export function folderListing(
  root: string,
  without: readonly string[] = [],
): string {
  const hash = createHash("sha256");
  const walk = (dir: string, rel: string): void => {
    let names: string[];
    try {
      names = readdirSync(dir).sort();
    } catch {
      hash.update(`${rel}\u0000unreadable\n`);
      return;
    }
    for (const name of names) {
      const path = join(dir, name);
      const at = rel ? `${rel}/${name}` : name;
      const info = lstatSync(path, { throwIfNoEntry: false });
      if (!info) continue;
      if (info.isSymbolicLink()) {
        let to: string;
        try {
          to = readlinkSync(path);
        } catch {
          to = "unreadable";
        }
        hash.update(`${at}\u0000link\u0000${to}\n`);
      } else if (info.isDirectory()) {
        if (name === "target" || name === ".git" || name === ".pymtheg")
          continue;
        if (without.includes(path)) continue;
        walk(path, at);
      } else if (info.isFile()) {
        let content = "";
        if (/\.(rs|toml|lock)$/.test(name))
          try {
            content = createHash("sha256")
              .update(readFileSync(path))
              .digest("hex");
          } catch {
            content = "unreadable";
          }
        hash.update(
          `${at}\u0000${info.size}\u0000${info.mtimeMs}\u0000${content}\n`,
        );
      }
    }
  };
  walk(root, "");
  return hash.digest("hex");
}

/**
 * Every `path = "…"` and `[workspace] members` entry a captured manifest
 * names, with the manifest's folder (relative to the project root); and
 * every `path = "…"` (a `[patch]`) and `paths = […]` entry a captured
 * Cargo configuration names, relative to the folder holding its `.cargo`
 * (as Cargo reads them; Opus review of 3d7fe37e).
 */
export function pathDependencies(
  contexts: readonly { path: string; text?: string | undefined }[],
): { base: string; value: string }[] {
  const out: { base: string; value: string }[] = [];
  const string = String.raw`"(?:[^"\\\n]|\\.)*"|'[^'\n]*'`;
  for (const manifest of contexts) {
    if (!manifest.text) continue;
    const config = /(^|\/)\.cargo\/config(\.toml)?$/.test(manifest.path);
    if (!config && !/(^|\/)Cargo\.toml$/.test(manifest.path)) continue;
    const base = config
      ? dirname(dirname(manifest.path))
      : dirname(manifest.path);
    const named = [
      ...[
        ...manifest.text.matchAll(
          new RegExp(String.raw`\bpath\s*=\s*(${string})`, "g"),
        ),
      ].map((m) => tomlString(m[1]!)),
      ...[
        ...manifest.text.matchAll(
          config
            ? /\bpaths\s*=\s*\[([^\]]*)\]/g
            : /\bmembers\s*=\s*\[([^\]]*)\]/g,
        ),
      ].flatMap((m) =>
        [...m[1]!.matchAll(new RegExp(string, "g"))].map((x) =>
          tomlString(x[0]),
        ),
      ),
    ];
    for (const value of named) if (value) out.push({ base, value });
  }
  return out;
}

/** What a run is prepared from, before anything runs (cheap checks only). */
export interface PreparedRun {
  /**
   * A hash of the Cargo configuration outside the project that the run
   * reads: the user's (copied into the run's crate cache) and any
   * `.cargo/config(.toml)` in a folder above the run. Only the hash is kept.
   */
  outside: string;
  manifest?: string;
  /** Direct, alias-only Cargo configs eligible for the metadata-only proof. */
  macroConfigs?: string;
  /** C-109: the owner's declared compiler inputs, verified for this key. */
  inputs?: VerifiedInputs;
}

export const checkoutRelative = (path: string) =>
  !/[:\\\0]/.test(path) &&
  path.split("/").every((part) => part && part !== "." && part !== "..");

export function confinedFile(path: string): boolean {
  try {
    return lstatSync(path).isFile() && realpathSync(path) === path;
  } catch {
    return false;
  }
}

/** Use the same captured selection in the command preflight and analysis. */
export function manifestPlan(
  root: string,
  contexts: readonly { path: string; text?: string | undefined }[],
  selection?: string,
): Pick<PreparedRun, "manifest"> | Unavailable {
  if (contexts.some((file) => file.path === "Cargo.toml")) return {};
  if (selection === undefined)
    return { unavailable: "no Cargo.toml at the project root" };
  if (!checkoutRelative(selection) || !selection.endsWith("/Cargo.toml"))
    return {
      unavailable:
        "graph.rustManifest must name a checkout-relative Cargo.toml",
    };
  const path = join(root, selection);
  if (
    existsSync(join(root, "Cargo.toml")) ||
    !contexts.some(
      (file) => file.path === selection && file.text !== undefined,
    ) ||
    !confinedFile(path)
  )
    return {
      unavailable: "graph.rustManifest must name a confined captured manifest",
    };
  return { manifest: selection };
}

/** Verify and hash the direct Cargo config inputs, with no includes. */
export function directCargoConfigKey(
  root: string,
  manifest: string,
  workDir: string,
  cargoHome: string,
  { run, aliasOnly }: { run?: string; aliasOnly?: boolean } = {},
): string | Unavailable {
  const names = ["config", "config.toml"];
  const filesIn = (dir: string) => {
    if (aliasOnly && hasAnalyzerProjectAt(dir))
      throw Error("rust-analyzer project override");
    return names.map((name) => join(dir, ".cargo", name));
  };
  const paths: (string | undefined)[] = [];
  try {
    for (let dir = dirname(join(root, manifest)); ; dir = dirname(dir)) {
      paths.push(...filesIn(dir));
      if (dir === root) break;
    }
    // Cargo sees the run folder between the checkout copy and workDir. It
    // does not exist in preflight, so both of its expected files are absent.
    paths.push(...(run ? filesIn(run) : [undefined, undefined]));
    for (let dir = realpathSync(workDir); ; dir = dirname(dir)) {
      paths.push(...filesIn(dir));
      if (dirname(dir) === dir) break;
    }
    paths.push(...names.map((name) => join(cargoHome, name)));
  } catch {
    return {
      unavailable:
        "the selected Rust manifest's Cargo config paths could not be verified",
    };
  }

  const digests: string[] = [];
  const unreadable = {
    unavailable:
      "the selected Rust manifest requires readable, regular Cargo config files with supported TOML",
  };
  for (const path of paths) {
    let fd: number | undefined;
    try {
      if (path !== undefined)
        fd = openSync(
          path,
          constants.O_RDONLY | constants.O_NOFOLLOW | constants.O_NONBLOCK,
        );
    } catch (error) {
      if ((error as NodeJS.ErrnoException).code !== "ENOENT") return unreadable;
    }
    if (fd === undefined) {
      digests.push("absent");
      continue;
    }
    try {
      if (
        !fstatSync(fd).isFile() ||
        (aliasOnly && realpathSync(path!) !== path)
      )
        return unreadable;
      const text = new TextDecoder("utf-8", {
        fatal: true,
        ignoreBOM: true,
      }).decode(readFileSync(fd));
      const config = readToml(text);
      if (!config) return unreadable;
      if (Object.hasOwn(config, "include"))
        return {
          unavailable:
            "Cargo config includes are unsupported for a selected Rust manifest",
        };
      if (aliasOnly && Object.keys(config).some((key) => key !== "alias"))
        return unreadable;
      digests.push(hashParts(text));
    } catch {
      return unreadable;
    } finally {
      closeSync(fd);
    }
  }
  return hashPartsOf(digests);
}

/**
 * The checks a run makes before it starts, shared with the warm query's key
 * (fifth review): a rust-project.json, and the hash of what the run reads
 * outside the checkout. The build target and the effective cfg flags are
 * Cargo's own answers, asked in the run (Sol review of 3d7fe37e, item 6);
 * every configuration text they come from is in the key.
 */
export function prepareRun(
  root: string,
  install: Pick<RustInstallation, "cargoHome">,
  contexts: readonly { path: string; text?: string | undefined }[],
  workDir: string,
  manifest?: string,
  /** Folders in a path dependency that are no input: others of the checkout
   * with packages of their own (toolchain-nested.ts). */
  without: readonly string[] = [],
): PreparedRun | Unavailable {
  if (manifest) {
    if (!install.cargoHome)
      return {
        unavailable: "no crate cache location (CARGO_HOME or HOME unset)",
      };
    if (hasAnalyzerProject(root, manifest))
      return {
        unavailable:
          "the selected Rust manifest has a rust-analyzer project override",
      };
    const outside = directCargoConfigKey(
      root,
      manifest,
      workDir,
      install.cargoHome,
    );
    return typeof outside === "string" ? { manifest, outside } : outside;
  }
  const read = (path: string) => {
    try {
      return readFileSync(path, "utf8");
    } catch {
      return undefined;
    }
  };
  // Cargo reads `.cargo/config` and `.cargo/config.toml` in every folder
  // above the run's copy of the project, then its CARGO_HOME (the user's,
  // copied); every such text is in the key.
  const read2: (string | undefined)[] = [];
  for (let dir = resolve(workDir); ; dir = dirname(dir)) {
    read2.push(
      read(join(dir, ".cargo", "config")),
      read(join(dir, ".cargo", "config.toml")),
    );
    if (dirname(dir) === dir) break;
  }
  const userPlain = read(join(install.cargoHome, "config"));
  const userToml = read(join(install.cargoHome, "config.toml"));
  // Sixth review E: what the run depends on outside the checkout. Every
  // `path = "…"` and every `[workspace] members` entry the captured
  // manifests name that resolves outside the root: whether it exists, and
  // every file in it (hashed with the rest; never stored or printed).
  // Manager’s review of 90c66e77, item 7: an edit to such a dependency’s
  // sources changes the key, as an edit in the checkout does; a dependency
  // it names outside the root in turn is followed too.
  const outsideDependencies: string[] = [];
  const queue = pathDependencies(contexts).map(({ base, value }) =>
    resolve(root, base, value.replace(/[*?[].*$/, "")),
  );
  const visited = new Set<string>();
  while (queue.length) {
    const at = queue.shift()!;
    const inside = relative(root, at);
    if (!inside.startsWith("..") && !isAbsolute(inside)) continue;
    if (visited.has(at)) continue;
    visited.add(at);
    const folder = statSync(at, { throwIfNoEntry: false })?.isDirectory();
    const cargo = folder ? read(join(at, "Cargo.toml")) : read(at);
    outsideDependencies.push(
      `${at}\u0000${existsSync(at)}\u0000${cargo === undefined ? "\u0000absent" : hashParts(cargo)}\u0000${folder ? folderListing(at, without) : ""}`,
    );
    if (folder && cargo !== undefined)
      for (const { value } of pathDependencies([
        { path: "Cargo.toml", text: cargo },
      ]))
        queue.push(resolve(at, value.replace(/[*?[].*$/, "")));
  }
  const macroConfigs = directCargoConfigKey(
    root,
    "Cargo.toml",
    workDir,
    install.cargoHome,
    { aliasOnly: true },
  );
  return {
    ...(typeof macroConfigs === "string" ? { macroConfigs } : {}),
    outside: hashParts(
      ...[...read2, userPlain, userToml].map((text) => text ?? "\u0000absent"),
      ...outsideDependencies.sort(),
    ),
  };
}

const hasAnalyzerProjectAt = (dir: string) =>
  ["rust-project.json", ".rust-project.json"].some((file) =>
    existsSync(join(dir, file)),
  );

export function hasAnalyzerProject(root: string, manifest: string): boolean {
  for (let dir = dirname(join(root, manifest)); ; dir = dirname(dir)) {
    if (hasAnalyzerProjectAt(dir)) return true;
    if (dir === root) return false;
  }
}

/**
 * A TOML string value written on one line (sixth review C): a basic string
 * (`"…"`, with escapes), a literal string (`'…'`), or either triple-quoted
 * form closed on the same line; a trailing comment is allowed. Undefined for
 * anything else (an array, a bare word, a string left open).
 */
export function tomlString(text: string): string | undefined {
  const comment = String.raw`\s*(?:#.*)?$`;
  const literal =
    new RegExp(String.raw`^'''([\s\S]*?)'''${comment}`).exec(text)?.[1] ??
    new RegExp(String.raw`^'([^'\n]*)'${comment}`).exec(text)?.[1];
  if (literal !== undefined) return literal;
  const basic =
    new RegExp(String.raw`^"""([\s\S]*?)"""${comment}`).exec(text)?.[1] ??
    new RegExp(String.raw`^"((?:[^"\\\n]|\\.)*)"${comment}`).exec(text)?.[1];
  if (basic === undefined) return undefined;
  try {
    return JSON.parse(`"${basic.replace(/\n/g, "\\n")}"`) as string;
  } catch {
    return undefined;
  }
}
