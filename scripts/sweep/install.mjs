// SPDX-License-Identifier: MIT
import { execFile } from "node:child_process";
import { createHash, randomUUID } from "node:crypto";
import { createReadStream, createWriteStream } from "node:fs";
import { lstat, mkdir, mkdtemp, readFile, readlink, realpath, writeFile } from "node:fs/promises";
import { dirname, isAbsolute, join, relative, resolve, sep } from "node:path";
import { Readable } from "node:stream";
import { pipeline } from "node:stream/promises";
import { promisify } from "node:util";

const extract = promisify(execFile);

// The dev sweep runs on Linux x64. Verify each native executable archive
// before extraction.
const nativeTools = {
  "bun@1.3.11": {
    url: "https://registry.npmjs.org/@oven/bun-linux-x64/-/bun-linux-x64-1.3.11.tgz",
    sha512: "z3GFCk1UBzDOOiEBHL32lVP7Edi26BhOjKb6bIc0nRyabbRiyON4++GR0zmd/H5zM5S0+UcXFgCGnD+b8avTLw==",
    entry: "package/bin/bun",
  },
  "nub@0.8.3": {
    url: "https://github.com/nubjs/nub/releases/download/v0.8.3/nub-linux-x64.tar.gz",
    sha256: "249b064916db290c53de5bc1721a1dd78cf82e0f951f320782598b477cad7af9",
    entry: "bin/nub",
  },
  "pnpm@12.0.0": {
    url: "https://registry.npmjs.org/@pnpm/exe.linux-x64/-/exe.linux-x64-12.0.0.tgz",
    sha512: "6Rsl+zEWMOmus7v7/9J3OE8EMvHyNAfxYmDfmhQG4J0985OuT3G3Ho9NSGHjkBn4aU4bgklWifRhe1HX8dUSyw==",
    entry: "package/pnpm",
  },
};

export async function installerCommand(setup, scratch) {
  if (!setup.native) return setup.command;
  const { url, sha256, sha512, entry } = setup.native;
  const cache = join(scratch, "install-cache");
  await mkdir(cache, { recursive: true });
  const directory = await mkdtemp(join(cache, `${setup.manager}-${setup.version}-`));
  const archive = join(directory, "tool.tgz");
  const response = await fetch(url, { signal: AbortSignal.timeout(120_000) });
  if (!response.ok) throw Error(`Installer download returned HTTP ${response.status}`);
  await pipeline(Readable.fromWeb(response.body), createWriteStream(archive));
  const digest = createHash(sha256 ? "sha256" : "sha512");
  for await (const chunk of createReadStream(archive)) digest.update(chunk);
  if (digest.digest(sha256 ? "hex" : "base64") !== (sha256 ?? sha512))
    throw Error("Installer archive checksum does not match the pin");
  await extract("tar", ["-xzf", archive, "-C", directory]);
  return join(directory, entry);
}

const lockfiles = {
  npm: ["npm-shrinkwrap.json", "package-lock.json"],
  pnpm: ["pnpm-lock.yaml"],
  yarn: ["yarn.lock"],
  bun: ["bun.lock"],
  nub: ["pnpm-lock.yaml"],
};

export async function installation(root, scratch, { legacyPeerDeps = false } = {}) {
  const read = (name) =>
    readFile(join(root, name), "utf8").catch(() => undefined);
  const text = await read("package.json");
  if (!text) return { status: "unsupported", reason: "missing-manifest" };
  let declared;
  try {
    declared = JSON.parse(text).packageManager;
  } catch {
    return { status: "unsupported", reason: "invalid-manifest" };
  }
  const exact =
    typeof declared === "string" &&
    /^(npm|pnpm|yarn|bun|nub)@(\d+\.\d+\.\d+(?:-[\w.-]+)?)(?:\+sha(?:224|256|384|512)\.[\da-f]+)?$/.exec(
      declared,
    );
  if (declared && !exact)
    return { status: "unsupported", reason: "unsupported-package-manager" };
  let manager, lock;
  for (const [name, names] of Object.entries(lockfiles)) {
    if (exact && exact[1] !== name) continue;
    if (!exact && name === "nub") continue;
    for (const file of names) {
      lock = await read(file);
      if (lock) break;
    }
    if (lock) {
      manager = name;
      break;
    }
  }
  if (!manager) return { status: "unsupported", reason: "missing-lockfile" };
  // Package-manager hooks can run outside the lifecycle path for Git sources.
  // The sweep supports registry and local workspace packages.
  if (
    /(?:^|[\s"'=:{,])(?:git\+|git:\/\/|git@[\w.-]+:|github:[\w.-]+\/)/im.test(
      lock,
    )
  )
    return { manager, status: "unsupported", reason: "git-dependency" };
  const cache = join(scratch, "install-cache");
  const env = {
    PATH: process.env.PATH,
    LC_ALL: "C.UTF-8",
    TMPDIR: scratch,
    XDG_CACHE_HOME: join(cache, "xdg-cache"),
    XDG_CONFIG_HOME: join(cache, "xdg-config"),
    XDG_DATA_HOME: join(cache, "xdg-data"),
    XDG_STATE_HOME: join(cache, "xdg-state"),
    NUB_HOME: join(cache, "nub"),
    COREPACK_HOME: join(cache, "corepack"),
    COREPACK_ENV_FILE: "0",
    COREPACK_ENABLE_PROJECT_SPEC: "0",
    COREPACK_ENABLE_AUTO_PIN: "0",
    COREPACK_ENABLE_DOWNLOAD_PROMPT: "0",
    npm_config_userconfig: join(cache, "npm-user.npmrc"),
    npm_config_globalconfig: join(cache, "npm-global.npmrc"),
    npm_config_ignore_scripts: "true",
    npm_config_script_shell: "/bin/false",
    npm_config_cache: join(cache, "npm"),
    YARN_RC_FILENAME: `.pymtheg-sweep-${randomUUID()}.yarnrc`,
    YARN_IGNORE_PATH: "1",
    YARN_ENABLE_SCRIPTS: "false",
    YARN_ENABLE_GLOBAL_CACHE: "false",
    YARN_NODE_LINKER: "node-modules",
    YARN_CACHE_FOLDER: join(cache, "yarn"),
    YARN_GLOBAL_FOLDER: join(cache, "yarn-global"),
  };
  if (manager === "npm")
    return {
      manager,
      command: exact ? "corepack" : "npm",
      prefix: exact ? [declared] : [],
      version: exact?.[2],
      args: [
        "ci",
        // Dev dependencies whatever the project's configuration says
        // (`omit=dev` in its .npmrc): their typings are what is measured.
        "--include=dev",
        ...(legacyPeerDeps ? ["--legacy-peer-deps"] : []),
        "--ignore-scripts",
        "--script-shell=/bin/false",
        "--no-audit",
        "--no-fund",
      ],
      env,
    };
  const specification = exact ? declared : manager === "bun" ? "bun@1.3.11" : undefined;
  const native = nativeTools[specification];
  if ((native || manager === "bun" || manager === "nub") &&
      (!native || process.platform !== "linux" || process.arch !== "x64")) {
    return { manager, status: "unsupported", reason: "installer-binary-unavailable" };
  }
  const frozen = ["install", "--frozen-lockfile", "--ignore-scripts"];
  if (manager === "bun" || manager === "nub") {
    return {
      manager,
      native,
      version: specification.split("@")[1],
      env,
      args: manager === "bun" ? [...frozen, "--cache-dir", join(cache, "bun")] : frozen,
    };
  }
  if (manager === "pnpm") {
    // Dev dependencies whatever the project's configuration says: through
    // pnpm's configuration environment, since pnpm 12 takes no value for
    // `--prod` (missingPackages checks the result either way).
    // (Not `dev`: for pnpm that installs only the dev dependencies.)
    env.npm_config_production = "false";
    const version = exact?.[2] ?? (/lockfileVersion:\s*['"]?6/.test(lock) ? "8.15.9" : "10.15.1");
    // The native pnpm 12 CLI uses the installer defaults for its virtual store.
    const legacy = Number.parseInt(version, 10) < 12;
    // C-113: an installation must not change another checkout's files. pnpm
    // hard-links packages from its content store by default, so a second
    // install from a shared store changes the metadata (ctime, link count)
    // of the first checkout's installed files, and a warm index then sees
    // them as stale. pnpm before 12 copies from the shared store. Native
    // pnpm 12.0.0 rejects the copy flag and hard-links with the copy setting
    // in the environment or project .npmrc. Corepack pnpm 12.25.1 accepts
    // the copy flag. Use a separate store on both pnpm 12 routes.
    const store = legacy ? join(cache, "pnpm") : await checkoutStore(cache, root);
    return {
      manager,
      command: "corepack",
      native,
      prefix: native ? [] : [exact ? declared : `pnpm@${version}`],
      version,
      env,
      args: [
        ...frozen,
        "--ignore-pnpmfile",
        ...(legacy ? [
          "--config.manage-package-manager-versions=false",
          "--virtual-store-dir=node_modules/.pnpm",
          `--config.cache-dir=${join(cache, "pnpm-meta")}`,
          "--package-import-method=copy",
        ] : []),
        "--store-dir",
        store,
      ],
    };
  }
  const classic = exact
    ? exact[2].startsWith("1.")
    : /^# yarn lockfile v1/m.test(lock);
  const yarn = exact ? declared : classic ? "yarn@1.22.22" : "yarn@4.9.2";
  if (!classic) {
    // The project's .yarnrc.yml is not given to Yarn (it can name plugins and
    // a yarnPath). Its catalogs and compression level are read as data and
    // written afresh to the sweep's own configuration file.
    const settings = yarnSettings((await read(".yarnrc.yml")) ?? "");
    if (settings === undefined)
      return { manager, status: "unsupported", reason: "unsupported-yarn-settings" };
    if (settings) await writeFile(join(root, env.YARN_RC_FILENAME), settings, { flag: "wx" });
  }
  return {
    manager,
    command: "corepack",
    prefix: [yarn],
    version: yarn.split("@")[1].split("+")[0],
    env,
    args: [
      "install",
      ...(classic
        ? [
            "--frozen-lockfile",
            "--ignore-scripts",
            "--non-interactive",
            "--production=false",
            "--cache-folder",
            join(cache, "yarn-classic"),
          ]
        : ["--immutable", "--mode=skip-build"]),
    ],
  };
}

/**
 * C-113: the pnpm 12 content store for one installation directory, keyed by
 * the directory's real location so that no two checkouts share a store and a
 * repeated install into the same checkout reuses its own.
 */
export async function checkoutStore(cache, root) {
  const location = await realpath(root).catch(() => resolve(root));
  return join(cache, "pnpm-checkout-stores", createHash("sha256").update(location).digest("hex").slice(0, 32));
}

/**
 * C-71: the catalogs (`catalog`, `catalogs`) and `compressionLevel` of a
 * .yarnrc.yml, read as data and serialized afresh. Catalogs map `catalog:`
 * dependency ranges to registry ranges; the compression level sets the
 * lockfile's cache key, which an immutable install must reproduce.
 *
 * The reader accepts a narrow YAML subset and refuses everything else. Every
 * line must stand alone: quotes and flow brackets close on their line, and
 * block scalars, anchors, aliases, tags, directives, document markers, merge
 * and complex keys, tabs in indentation and control characters other than
 * the YAML line breaks (LF, CR, CRLF) are refused. Under those rules a line
 * at column 0 is always a top-level key, so the three settings are found
 * without reading the rest. Each must then be a block mapping of plain or
 * quoted scalars with fixed indentation: package names to npm ranges (or
 * `npm:` aliases), catalog names to such mappings, and `mixed` or 0–9.
 *
 * Returns the configuration text ("" when there is nothing to copy) or
 * undefined to refuse: when a document that mentions these settings falls
 * outside the subset, or a value fails validation. A document outside the
 * subset that never mentions them yields "" as before C-71.
 */
const packageName = /^(?:@[A-Za-z0-9._~-]+\/)?[A-Za-z0-9._~-]+$/;
const catalogName = /^[A-Za-z0-9._~-]+$/;
const registryRange = /^(?:npm:(?:@[A-Za-z0-9._~-]+\/)?[A-Za-z0-9._~-]+@)?[A-Za-z0-9^~<>=|*.+ -]+$/;

export function yarnSettings(text) {
  const mentioned = /catalog|compressionLevel/.test(text);
  const refuse = () => (mentioned ? undefined : "");
  const source = text.replace(/^\uFEFF/, "");
  // Control characters other than tab, line feed and carriage return (of the
  // C1 range only NEL), and the Unicode line, paragraph and BOM marks.
  if (/[[\p{Cc}--[\t\n\r\x80-\x84\x86-\x9f]]\u2028\u2029\uFEFF]/v.test(source)) return refuse();
  const lines = [];
  for (const raw of source.split(/\r\n|\r|\n/)) {
    const line = scanYamlLine(raw);
    if (line === undefined) return refuse();
    if (line) lines.push(line);
  }
  const found = {};
  for (let i = 0; i < lines.length; i++) {
    const { indent, key, value } = lines[i];
    // A sequence may sit at its parent key's indentation (`plugins:` then
    // `- path: …` at column 0).
    if (indent > 0 || lines[i].sequence) continue;
    if (key === undefined) return refuse();
    if (!["catalog", "catalogs", "compressionLevel"].includes(key)) continue;
    if (key in found) return undefined;
    const block = [];
    while (i + 1 < lines.length && (lines[i + 1].indent > 0 || lines[i + 1].sequence)) block.push(lines[++i]);
    if (key === "compressionLevel") {
      if (block.length || value === undefined || !/^(?:mixed|[0-9])$/.test(value)) return undefined;
      found[key] = value;
    } else {
      if (value !== undefined) return undefined;
      const map = blockMapping(block, 0);
      if (!map) return undefined;
      if (key === "catalog") {
        if (!ranges(map)) return undefined;
        found.catalog = map.entries;
      } else {
        const groups = [];
        for (const [name, , children] of map.entries) {
          if (!catalogName.test(name) || !children) return undefined;
          const inner = blockMapping(children, map.indent);
          if (!inner || !ranges(inner)) return undefined;
          groups.push([name, inner.entries]);
        }
        found.catalogs = groups;
      }
    }
  }
  const out = [];
  const pairs = (entries, pad) => entries.map(([name, range]) =>
    `${pad}${JSON.stringify(name)}: ${JSON.stringify(range)}`);
  if (found.catalog?.length) out.push("catalog:", ...pairs(found.catalog, "  "));
  if (found.catalogs?.length) {
    out.push("catalogs:");
    for (const [name, entries] of found.catalogs)
      if (entries.length) out.push(`  ${JSON.stringify(name)}:`, ...pairs(entries, "    "));
  }
  if (found.compressionLevel !== undefined) out.push(`compressionLevel: ${found.compressionLevel}`);
  return out.length ? `${out.join("\n")}\n` : "";
}

// A block mapping deeper than `parent`: every entry at one indentation, with
// its value on the line or (value-less) its deeper lines as children.
function blockMapping(lines, parent) {
  if (!lines.length) return { indent: parent + 2, entries: [] };
  const indent = lines[0].indent;
  if (indent <= parent) return undefined;
  const entries = [];
  const names = new Set();
  for (let i = 0; i < lines.length; i++) {
    const line = lines[i];
    if (line.indent !== indent || line.key === undefined || names.has(line.key)) return undefined;
    names.add(line.key);
    const children = [];
    while (i + 1 < lines.length && lines[i + 1].indent > indent) children.push(lines[++i]);
    if (line.value !== undefined && children.length) return undefined;
    entries.push([line.key, line.value, line.value === undefined ? children : undefined]);
  }
  return { indent, entries };
}

function ranges(map) {
  for (const entry of map.entries) {
    const [name, range, children] = entry;
    if (children || typeof range !== "string" || !packageName.test(name) ||
        !registryRange.test(range) || range !== range.trim() || /^(?:null|true|false|~)$/i.test(range))
      return false;
    entry.length = 2;
  }
  return true;
}

// One line of the subset: undefined to refuse, null for a blank or comment
// line, or its indentation and (for a `key: value` line) the key and the
// scalar value (undefined when empty). Lines that are not `key: value`
// (sequence entries, one-line flow collections) are kept without a key.
function scanYamlLine(raw) {
  const indent = /^ */.exec(raw)[0].length;
  const body = raw.slice(indent);
  if (body === "" || body.startsWith("#")) return null;
  if (body.startsWith("\t")) return undefined;
  if (indent === 0 && /^(?:---|\.\.\.|%)/.test(body)) return undefined;
  // Tokenize: quoted scalars must close; flow brackets must balance; a
  // comment starts at `#` after whitespace outside quotes.
  let depth = 0;
  let start = true;
  let content = body.length;
  for (let i = 0; i < body.length; i++) {
    const c = body[i];
    if (c === "#" && (i === 0 || body[i - 1] === " ")) {
      content = i;
      break;
    }
    if (start && (c === "\"" || c === "'")) {
      let j = i + 1;
      for (; j < body.length; j++) {
        if (c === "\"" && body[j] === "\\") j++;
        else if (body[j] === c) {
          if (c === "'" && body[j + 1] === "'") j++;
          else break;
        }
      }
      if (j >= body.length) return undefined;
      i = j;
      start = false;
      continue;
    }
    if (start && /[|>&*!%@`?]/.test(c)) return undefined;
    if (c === "[" || c === "{") {
      if (!start && depth === 0) {
        start = false;
        continue;
      }
      depth++;
      start = true;
      continue;
    }
    if ((c === "]" || c === "}") && depth > 0) {
      depth--;
      start = false;
      continue;
    }
    if (c === "," && depth > 0) {
      start = true;
      continue;
    }
    if ((c === ":" || c === "-") && (body[i + 1] === " " || i + 1 === body.length) &&
        (c === ":" || start)) {
      start = true;
      continue;
    }
    if (c !== " ") start = false;
  }
  if (depth !== 0) return undefined;
  const text = body.slice(0, content).trimEnd();
  if (/^<<\s*:/.test(text)) return undefined;
  const pair = /^("(?:[^"\\]|\\.)*"|'(?:[^']|'')*'|[^\s"'#:[\]{},-][^:#]*?|-[^\s:#][^:#]*?)\s*:(?:\s+(.*))?$/.exec(text);
  if (!pair) return { indent, sequence: /^-(?: |$)/.test(text) };
  const key = scalar(pair[1]);
  if (key === undefined) return undefined;
  if (pair[2] === undefined || pair[2] === "") return { indent, key, value: undefined };
  const value = /^[[{]/.test(pair[2]) ? null : scalar(pair[2]);
  if (value === undefined) return undefined;
  return { indent, key, value };
}

function scalar(text) {
  if (text.startsWith("\"")) {
    try {
      const value = JSON.parse(text);
      return typeof value === "string" ? value : undefined;
    } catch {
      return undefined;
    }
  }
  if (text.startsWith("'")) return /^'(?:[^']|'')*'$/.test(text) ? text.slice(1, -1).replaceAll("''", "'") : undefined;
  return /:\s|\s#/.test(text) ? undefined : text.trim();
}

/**
 * Review round 3 of C-42: whether the install is complete. For the root and
 * every workspace, every package its manifest declares in `dependencies` and
 * `devDependencies` (the direct dependencies its lockfile lists for it) must
 * resolve on disk from that workspace's directory, as Node resolves a
 * package: its own `node_modules`, then each parent's up to the root.
 * Optional and peer dependencies may be absent. Returns the missing ones.
 */
export async function missingPackages(root) {
  const read = async (path) => {
    try {
      return await readFile(join(root, path), "utf8");
    } catch {
      return undefined;
    }
  };
  const manifest = (text) => {
    try {
      return JSON.parse(text);
    } catch {
      return undefined;
    }
  };
  const rootManifest = manifest(await read("package.json")) ?? {};
  // Workspace patterns: package.json `workspaces` (npm, yarn, bun) and
  // pnpm-workspace.yaml `packages`.
  const declared = Array.isArray(rootManifest.workspaces)
    ? rootManifest.workspaces
    : rootManifest.workspaces?.packages ?? [];
  const yaml = (await read("pnpm-workspace.yaml")) ?? "";
  const listed = workspacePatterns(yaml);
  // Equivalent spellings (`./packages/*`, `packages//*/`) compare equal;
  // a pattern that leaves the root is ignored.
  const normalize = (pattern) => {
    const parts = [];
    for (const part of pattern.split("/")) {
      if (part === "" || part === ".") continue;
      if (part === "..") return undefined;
      parts.push(part);
    }
    return parts.join("/");
  };
  const all = [...declared, ...listed].filter((pattern) => typeof pattern === "string");
  const patterns = all.filter((pattern) => !pattern.startsWith("!")).map(normalize)
    .filter((pattern) => pattern !== undefined);
  const excluded = all.filter((pattern) => pattern.startsWith("!")).map((pattern) => normalize(pattern.slice(1)))
    .filter((pattern) => pattern !== undefined);
  const { readdir } = await import("node:fs/promises");
  const directories = async (path) => {
    try {
      return (await readdir(join(root, path), { withFileTypes: true }))
        .filter((entry) => entry.isDirectory() && entry.name !== "node_modules")
        .map((entry) => (path ? `${path}/${entry.name}` : entry.name));
    } catch {
      return [];
    }
  };
  const expand = async (pattern) => {
    let found = [""];
    for (const part of pattern ? pattern.split("/") : []) {
      const next = [];
      for (const base of found)
        if (part === "*") next.push(...(await directories(base)));
        else if (part.includes("*") && part !== "**") {
          // A wildcard inside a segment, as in TanStack Query's `!examples/vue/2*`.
          const match = new RegExp(`^${part.split("*").map((text) =>
            text.replace(/[.+?^${}()|[\]\\]/g, "\\$&")).join("[^/]*")}$`);
          next.push(...(await directories(base)).filter((path) => match.test(path.slice(path.lastIndexOf("/") + 1))));
        } else if (part === "**") {
          const every = [base];
          for (let i = 0; i < every.length; i++)
            every.push(...(await directories(every[i])));
          next.push(...every);
        } else next.push(base ? `${base}/${part}` : part);
      found = next;
    }
    return found;
  };
  const workspaces = new Set([""]);
  const skip = new Set();
  for (const pattern of excluded)
    for (const path of await expand(pattern)) skip.add(path);
  for (const pattern of patterns)
    for (const path of await expand(pattern))
      if (!skip.has(path) && (await read(`${path}/package.json`)) !== undefined)
        workspaces.add(path);
  const manifests = new Map();
  const named = new Map();
  for (const workspace of workspaces) {
    const own = manifest(await read(`${workspace ? `${workspace}/` : ""}package.json`)) ?? {};
    manifests.set(workspace, own);
    if (typeof own.name === "string") named.set(own.name, workspace);
  }
  const top = resolve(root);
  const topReal = await realpath(top);
  const within = (base, path) => {
    const inside = relative(base, path);
    return inside === "" || (inside !== ".." && !inside.startsWith("../") && !isAbsolute(inside));
  };
  const exists = (path) => lstat(path).then(() => true, (error) =>
    error.code === "ENOENT" ? false : Promise.reject(error));
  // pnpm links a workspace dependency to the package's publish directory,
  // which only the project's build creates: Material UI's
  // `packages/mui-material/build` (`publishConfig.directory`) and Drizzle's
  // `drizzle-orm/dist` (`workspace:./drizzle-orm/dist`, and
  // `link:../drizzle-orm/dist` in its integrations). Such a link counts as
  // installed only when its target is missing, lies strictly inside the
  // same-named workspace, and is exactly that workspace's declared
  // `publishConfig.directory` or the path the dependency itself declares
  // (`workspace:` with an explicit `./` or `../` path, or `link:`).
  //
  // The declared path may come from the dependent workspace or from the
  // workspace whose `node_modules` holds the link (`level`). Node skips a
  // dangling link and looks further up: Drizzle's drizzle-kit declares
  // `workspace:./drizzle-orm/dist`, which pnpm resolves under drizzle-kit,
  // and drizzle-kit then resolves through the root's link, which the root
  // declares with the same text.
  const explicitPath = (owner, specifier) => {
    const path = typeof specifier === "string" &&
      (/^workspace:(\.\.?\/.*)$/.exec(specifier) ?? /^link:([^/].*)$/.exec(specifier));
    return path ? resolve(top, owner, path[1]) : undefined;
  };
  const unbuilt = async (entry, target, name, workspace, specifier, level) => {
    const owner = named.get(name);
    if (owner === undefined) return false;
    const ownerDirectory = resolve(top, owner);
    const declared = [explicitPath(workspace, specifier)];
    const directory = manifests.get(owner)?.publishConfig?.directory;
    if (typeof directory === "string") declared.push(resolve(ownerDirectory, directory));
    const holder = manifests.get(level);
    if (holder && level !== workspace)
      declared.push(explicitPath(level, holder.dependencies?.[name] ?? holder.devDependencies?.[name]));
    if (!declared.includes(target) || target === ownerDirectory || !within(ownerDirectory, target)) return false;
    // The paths as written must be where the files are: the link's own
    // directory and the workspace are real directories from the checkout
    // root down, with no symbolic link among them, and so is every existing
    // directory on the way to the output, which must be missing. A link out
    // and back (`out -> /elsewhere -> …/dist`) does not count.
    return (await plainPath(dirname(entry))) === "present" && (await plainPath(ownerDirectory)) === "present" &&
      (await plainPath(target)) === "missing";
  };
  // "present" when every component of `path` below the checkout root is a
  // directory that is not a symbolic link, "missing" when such components
  // lead to one that does not exist, otherwise undefined.
  const plainPath = async (path) => {
    if (!within(top, path)) return undefined;
    let current = top;
    for (const part of relative(top, path).split(sep).filter(Boolean)) {
      current = join(current, part);
      let info;
      try {
        info = await lstat(current);
      } catch (error) {
        return error.code === "ENOENT" ? "missing" : undefined;
      }
      if (info.isSymbolicLink() || !info.isDirectory()) return undefined;
    }
    return "present";
  };
  // A link's target as Node follows it, for a raw target in the forms pnpm
  // writes: relative, with `..` only as its leading segments
  // (`../../packages/mui-material/build`). A later `..` (`bridge/../dist`)
  // would be resolved by the system after following `bridge`, not as written,
  // so such a target is not used. Text made only of `..` segments
  // (`../..`) is used only for an explicit `link:` dependency
  // (`ascending`), whose declared path the caller then requires it to be:
  // Nitro's playground declares `nitro: link:..` and pnpm writes
  // `playground/node_modules/nitro -> ../..`.
  const linkTarget = async (path, ascending = false) => {
    let raw;
    try {
      if (!(await lstat(path)).isSymbolicLink()) return undefined;
      raw = await readlink(path);
    } catch {
      return undefined;
    }
    const parts = raw.split("/");
    const climb = parts.findIndex((part) => part !== "..");
    if (climb < 0) return ascending ? resolve(dirname(path), raw) : undefined;
    if (isAbsolute(raw) || parts.slice(climb).some((part) => part === ".." || part === "." || part === ""))
      return undefined;
    return resolve(dirname(path), raw);
  };
  // A `link:` dependency is decided by the nearest `node_modules` entry,
  // which must be a symbolic link to exactly the declared path inside the
  // checkout, whatever it holds. Node loads it from its manifest or, without
  // one, from an index file (Drizzle's
  // `link:eslint/eslint-plugin-drizzle-internal` holds only an index.js).
  const resolves = async (workspace, name, specifier) => {
    const link = typeof specifier === "string" && specifier.startsWith("link:");
    const declared = link ? resolve(top, workspace, specifier.slice(5)) : undefined;
    if (link && (specifier.length === 5 || isAbsolute(specifier.slice(5)) || !within(top, declared)))
      return false;
    for (let path = workspace; ; path = path.includes("/") ? path.slice(0, path.lastIndexOf("/")) : "") {
      const entry = resolve(top, path, "node_modules", name);
      const target = await linkTarget(entry, link);
      if (link) {
        if (target !== undefined || (await exists(entry))) {
          if (target !== declared) return false;
          // Where Node really loads it from: the entry with every link on
          // the way followed (an aliased `node_modules` parent leads
          // elsewhere) must be the declared directory's real location, in
          // the checkout, and the file it loads must sit there itself.
          let loaded, declaredReal;
          try {
            loaded = await realpath(entry);
          } catch {
            return unbuilt(entry, target, name, workspace, specifier, path);
          }
          try {
            declaredReal = await realpath(declared);
          } catch {
            return false;
          }
          if (loaded !== declaredReal || !within(topReal, loaded)) return false;
          // Node reads package.json first whenever it exists (its `main` may
          // name another file), so an index file is a fallback only when no
          // manifest is there at all. An existing manifest that is a link or
          // not a regular file declines the load.
          let manifestInfo;
          try {
            manifestInfo = await lstat(join(loaded, "package.json"));
          } catch (error) {
            if (error.code !== "ENOENT") return false;
          }
          if (manifestInfo) return manifestInfo.isFile();
          // Without a manifest Node tries index.js, index.json, then
          // index.node, skipping what is missing or a directory, and loads
          // the first other entry, following a link. That first entry
          // decides here: a plain regular file counts, anything else (a
          // link to a file anywhere, or, conservatively, a link to a
          // directory or a dangling link) declines the load, whatever
          // follows it.
          for (const file of ["index.js", "index.json", "index.node"]) {
            let info;
            try {
              info = await lstat(join(loaded, file));
            } catch (error) {
              if (error.code === "ENOENT" || error.code === "ENOTDIR") continue;
              return false;
            }
            if (info.isDirectory()) continue;
            return info.isFile();
          }
          return false;
        }
      } else if ((await read(relative(top, join(entry, "package.json")))) !== undefined ||
          (target !== undefined && (await unbuilt(entry, target, name, workspace, specifier, path))))
        return true;
      if (!path) return false;
    }
  };
  const missing = [];
  for (const workspace of [...workspaces].sort()) {
    const own = manifests.get(workspace);
    for (const field of ["dependencies", "devDependencies"])
      for (const [name, specifier] of Object.entries(own[field] ?? {}).sort(([a], [b]) => (a < b ? -1 : a > b ? 1 : 0)))
        if (!(await resolves(workspace, name, specifier)))
          missing.push(`${workspace || "."}: ${name}`);
  }
  return missing;
}

/**
 * The `packages` list of a pnpm-workspace.yaml, in block style
 * (`packages:` then `- "packages/*"` lines, indented or not) or flow style
 * (`packages: ["packages/*", apps/*]`, also over several lines). Quotes and
 * trailing comments are removed, on every line (the first of a flow list
 * too). Lines may end in CRLF, and a UTF-8 byte order mark is ignored.
 */
export function workspacePatterns(yaml) {
  const uncomment = (text) => text.replace(/(^|\s)#.*$/, "");
  const clean = (item) =>
    uncomment(item)
      .trim()
      .replace(/^(['"])(.*)\1$/, "$2")
      .trim();
  const lines = yaml.replace(/^\uFEFF/, "").split(/\r?\n/);
  const start = lines.findIndex((line) => /^packages\s*:/.test(line));
  if (start < 0) return [];
  const rest = uncomment(lines[start].replace(/^packages\s*:\s*/, ""));
  if (rest.startsWith("[")) {
    // Flow style: up to the closing bracket.
    let text = rest;
    for (let i = start + 1; !text.includes("]") && i < lines.length; i++)
      text += " " + uncomment(lines[i]);
    const inner = text.slice(1, text.indexOf("]"));
    return inner.split(",").map(clean).filter(Boolean);
  }
  const items = [];
  for (const line of lines.slice(start + 1)) {
    if (/^\s*(#.*)?$/.test(line)) continue;
    const item = /^\s*-\s*(.*)$/.exec(line);
    if (!item) break;
    items.push(clean(item[1]));
  }
  return items.filter(Boolean);
}
