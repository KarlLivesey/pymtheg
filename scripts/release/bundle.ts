// SPDX-License-Identifier: MIT
// Standalone bundles for install.sh / install.ps1: per platform, the official
// Node.js runtime (verified against nodejs.org's SHASUMS256.txt), the packed
// app with its production dependencies, and a bin/pymtheg launcher that runs
// the bundled Node. Writes pymtheg-<target>.tar.gz (pymtheg-win-x64.zip) and
// SHA256SUMS to --out. Publishes nothing. The archives are reproducible
// (scripts/release/archive.ts): every member is dated SOURCE_DATE_EPOCH, or
// the commit time when that is unset.
//
//   npm pack --pack-destination /tmp/p
//   node scripts/release/bundle.ts --pack /tmp/p/pymtheg-<v>.tgz --out DIR
//     [--node 24.x.y] [--targets linux-x64,...] [--cache DIR]
//
// SHASUMS256.txt is fetched from nodejs.org on every run; --cache keeps only
// Node archives, and each is checked against those sums before it is used.
//
// Needs git and tar, and for the Windows target unzip, on PATH. On Windows
// itself it uses the system's tar.exe (bsdtar), which also reads zip
// archives, and npm.cmd. The app is
// JavaScript and wasm grammars, but an optional dependency may be a program
// per platform: the dependencies are installed from the lockfile once for each
// target, as npm would there.
import { spawnSync } from "node:child_process";
import { createHash } from "node:crypto";
import {
  chmodSync,
  cpSync,
  existsSync,
  mkdirSync,
  mkdtempSync,
  readdirSync,
  readFileSync,
  renameSync,
  rmSync,
  writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { parseArgs } from "node:util";
import { archiveTime, writeTarGz, writeZip } from "./archive.ts";

const root = resolve(import.meta.dirname, "../..");
/** Node 24 LTS release the bundles carry unless --node says otherwise. */
const NODE_VERSION = "24.23.0";
const TARGETS: Record<
  string,
  { node: string; ext: string; os: string; cpu: string }
> = {
  "linux-x64": { node: "linux-x64", ext: "tar.xz", os: "linux", cpu: "x64" },
  "linux-arm64": {
    node: "linux-arm64",
    ext: "tar.xz",
    os: "linux",
    cpu: "arm64",
  },
  "darwin-x64": { node: "darwin-x64", ext: "tar.gz", os: "darwin", cpu: "x64" },
  "darwin-arm64": {
    node: "darwin-arm64",
    ext: "tar.gz",
    os: "darwin",
    cpu: "arm64",
  },
  "win-x64": { node: "win-x64", ext: "zip", os: "win32", cpu: "x64" },
};

const { values } = parseArgs({
  options: {
    pack: { type: "string" },
    out: { type: "string" },
    node: { type: "string", default: NODE_VERSION },
    targets: { type: "string", default: Object.keys(TARGETS).join(",") },
    cache: { type: "string" },
  },
});
if (!values.pack || !values.out)
  throw Error("Use: bundle.ts --pack PYMTHEG.tgz --out DIR [--node VERSION]");
const pack = resolve(values.pack);
const out = resolve(values.out);
const nodeVersion = values.node.replace(/^v/, "");
if (!/^\d+\.\d+\.\d+$/.test(nodeVersion))
  throw Error(`--node ${values.node} is not a Node.js version such as 24.1.0`);
const targets = values.targets.split(",").map((t) => t.trim());
for (const t of targets) if (!TARGETS[t]) throw Error(`Unknown target ${t}`);
const work = mkdtempSync(join(tmpdir(), "pymtheg-bundle-"));
const cache = resolve(values.cache ?? join(work, "downloads"));
mkdirSync(out, { recursive: true });
mkdirSync(cache, { recursive: true });

const windows = process.platform === "win32";
/** The system's bsdtar on Windows: GNU tar from Git reads C:\\ as a host. */
const tar = windows
  ? join(process.env.SystemRoot ?? "C:\\Windows", "System32", "tar.exe")
  : "tar";
function run(command: string, args: string[], cwd?: string): void {
  // npm is npm.cmd on Windows, which runs only through a shell.
  const r =
    windows && command === "npm"
      ? spawnSync("npm.cmd " + args.map((a) => `"${a}"`).join(" "), {
          cwd,
          stdio: "inherit",
          shell: true,
        })
      : spawnSync(command, args, { cwd, stdio: "inherit" });
  if (r.error) throw r.error;
  if (r.status !== 0)
    throw Error(`${command} ${args.join(" ")} exited ${r.status}`);
}
const sha256 = (file: string) =>
  createHash("sha256").update(readFileSync(file)).digest("hex");

async function fetchBytes(url: string): Promise<Buffer> {
  const response = await fetch(url);
  if (!response.ok) throw Error(`${url}: HTTP ${response.status}`);
  if (!response.url.startsWith("https://nodejs.org/"))
    throw Error(`${url} was redirected to ${response.url}`);
  return Buffer.from(await response.arrayBuffer());
}

/** `file` if its SHA-256 is `want`, else downloaded afresh and checked again. */
async function verifiedDownload(
  url: string,
  file: string,
  want: string,
): Promise<void> {
  if (existsSync(file) && sha256(file) === want) return;
  writeFileSync(`${file}.part`, await fetchBytes(url));
  renameSync(`${file}.part`, file);
  if (sha256(file) !== want)
    throw Error(`${url} does not match nodejs.org's SHASUMS256.txt`);
}

try {
  // 1. The app: the packed package.
  const appSource = join(work, "app");
  mkdirSync(appSource);
  run(tar, ["-xzf", pack, "-C", appSource]);
  const app = join(appSource, "package");
  const { version, optionalDependencies = {} } = JSON.parse(
    readFileSync(join(app, "package.json"), "utf8"),
  ) as { version: string; optionalDependencies?: Record<string, string> };
  cpSync(join(root, "package-lock.json"), join(app, "package-lock.json"));

  // 2. Node's checksums, fresh from nodejs.org, then each target.
  const base = `https://nodejs.org/dist/v${nodeVersion}`;
  const expected = new Map(
    (await fetchBytes(`${base}/SHASUMS256.txt`))
      .toString("utf8")
      .split("\n")
      .filter(Boolean)
      .map((line) => line.split(/\s+/).reverse() as [string, string]),
  );
  const archives: string[] = [];
  // Every archive member carries this time: the commit's unless
  // SOURCE_DATE_EPOCH says otherwise.
  const mtime = archiveTime(() => {
    const r = spawnSync("git", ["log", "-1", "--format=%ct"], {
      cwd: root,
      encoding: "utf8",
    });
    const seconds = Number(r.stdout?.trim());
    if (r.status !== 0 || !Number.isInteger(seconds) || seconds <= 0)
      throw Error("No commit time from git; set SOURCE_DATE_EPOCH");
    return seconds;
  });
  for (const target of targets) {
    const { node, ext, os, cpu } = TARGETS[target]!;
    const name = `node-v${nodeVersion}-${node}`;
    const archive = join(cache, `${name}.${ext}`);
    const want = expected.get(`${name}.${ext}`);
    if (!want)
      throw Error(`nodejs.org's SHASUMS256.txt lists no ${name}.${ext}`);
    await verifiedDownload(`${base}/${name}.${ext}`, archive, want);

    const stage = join(work, "stage", target);
    const dir = join(stage, `pymtheg-${target}`);
    mkdirSync(join(dir, "bin"), { recursive: true });
    mkdirSync(join(dir, "node"), { recursive: true });
    const unpacked = join(work, "node", target);
    mkdirSync(unpacked, { recursive: true });
    if (ext === "zip" && !windows)
      run("unzip", ["-q", archive, "-d", unpacked]);
    else run(tar, ["-xf", archive, "-C", unpacked]);
    const nodeDir = join(unpacked, name);
    // Only the runtime and its licence; npm, headers and docs stay out.
    if (ext === "zip")
      cpSync(join(nodeDir, "node.exe"), join(dir, "node/node.exe"));
    else {
      mkdirSync(join(dir, "node/bin"));
      cpSync(join(nodeDir, "bin/node"), join(dir, "node/bin/node"));
    }
    cpSync(join(nodeDir, "LICENSE"), join(dir, "node/LICENSE"));
    // The app with its production dependencies, as npm installs them there.
    cpSync(app, join(dir, "app"), { recursive: true });
    run(
      "npm",
      [
        "ci",
        "--omit=dev",
        "--ignore-scripts",
        "--no-audit",
        "--no-fund",
        `--os=${os}`,
        `--cpu=${cpu}`,
      ],
      join(dir, "app"),
    );
    // npm leaves out an optional dependency without failing.
    for (const name of Object.keys(optionalDependencies))
      if (
        name.endsWith(`-${os}-${cpu}`) &&
        !existsSync(join(dir, "app/node_modules", name))
      )
        throw Error(`npm installed no ${name} for ${target}`);

    // Launcher, installer copy (for `pymtheg upgrade`) and notices.
    if (ext === "zip") {
      cpSync(
        join(root, "scripts/release/pymtheg.cmd"),
        join(dir, "bin/pymtheg.cmd"),
      );
      cpSync(join(root, "install.ps1"), join(dir, "install.ps1"));
    } else {
      cpSync(
        join(root, "scripts/release/pymtheg.sh"),
        join(dir, "bin/pymtheg"),
      );
      chmodSync(join(dir, "bin/pymtheg"), 0o755);
      cpSync(join(root, "install.sh"), join(dir, "install.sh"));
    }
    writeFileSync(
      join(dir, "THIRD-PARTY-NOTICES"),
      readFileSync(join(app, "THIRD-PARTY-NOTICES"), "utf8") +
        "\n" +
        "=".repeat(78) +
        `\nNode.js ${nodeVersion}\nShipped as: the runtime in node/ (standalone bundle only)\n` +
        "Licence: MIT, with the licences of the components Node.js bundles\n" +
        "Source: https://nodejs.org/\n\n--- LICENSE ---\n" +
        readFileSync(join(nodeDir, "LICENSE"), "utf8"),
    );
    writeFileSync(join(dir, "VERSION"), `${version}\n`);

    const file = `pymtheg-${target}.${ext === "zip" ? "zip" : "tar.gz"}`;
    await (ext === "zip" ? writeZip : writeTarGz)(
      dir,
      `pymtheg-${target}`,
      join(out, file),
      mtime,
    );
    archives.push(file);
    console.log(`${file}: Pymtheg ${version}, Node.js ${nodeVersion}`);
  }

  // 3. Checksums of every archive in --out.
  const all = readdirSync(out)
    .filter((f) => /^pymtheg-.*\.(tar\.gz|zip)$/.test(f))
    .sort();
  writeFileSync(
    join(out, "SHA256SUMS"),
    all.map((f) => `${sha256(join(out, f))}  ${f}\n`).join(""),
  );
  console.log(`SHA256SUMS: ${all.length} archives in ${out}`);
} finally {
  rmSync(work, { recursive: true, force: true });
}
