// SPDX-License-Identifier: MIT
// `pymtheg upgrade`: for a standalone install (install.sh / install.ps1),
// runs the installer the bundle carries, which installs the latest release
// (or PYMTHEG_VERSION) with the same PYMTHEG_* settings, then refreshes the
// agent entries `pymtheg install` made. An npm install is upgraded with npm.
//
// The installer runs under the system shell (or Windows PowerShell) named by
// absolute path, with a system PATH: upgrade is often run inside a project,
// and a project's own `sh`, `curl` or `powershell` on PATH or in the working
// directory must not run. The user's PATH goes along as PYMTHEG_USER_PATH,
// which the installer only reads to say whether its link is on PATH.
import { spawnSync } from "node:child_process";
import { existsSync, realpathSync, statSync } from "node:fs";
import { isAbsolute, join } from "node:path";
import { identity } from "../shared/identity.js";

const UNIX_SHELLS = ["/bin/sh", "/usr/bin/sh"];
const UNIX_PATH = "/usr/bin:/bin:/usr/sbin:/sbin";

interface InstallerHost {
  readonly command: string;
  readonly args: readonly string[];
  readonly path: string;
}

/** A shell that only the system administrator can change. */
function systemFile(path: string): boolean {
  try {
    const info = statSync(realpathSync(path));
    return info.isFile() && info.uid === 0 && (info.mode & 0o022) === 0;
  } catch {
    return false;
  }
}

function installerHost(installer: string, windows: boolean): InstallerHost {
  if (windows) {
    const systemRoot = process.env.SystemRoot ?? process.env.windir;
    const system32 =
      systemRoot && isAbsolute(systemRoot) && join(systemRoot, "System32");
    const powershell =
      system32 && join(system32, "WindowsPowerShell", "v1.0", "powershell.exe");
    if (!system32 || !powershell || !existsSync(powershell))
      throw Error(
        `${identity.cli} upgrade: Windows PowerShell was not found under %SystemRoot%`,
      );
    return {
      command: powershell,
      args: ["-NoProfile", "-ExecutionPolicy", "Bypass", "-File", installer],
      path: [system32, systemRoot, join(powershell, "..")].join(";"),
    };
  }
  const shell = UNIX_SHELLS.find(systemFile);
  if (!shell)
    throw Error(
      `${identity.cli} upgrade: no system shell (${UNIX_SHELLS.join(" or ")}, owned by root and not writable by others) to run the installer with`,
    );
  return { command: shell, args: [installer], path: UNIX_PATH };
}

/** This process's environment with PATH replaced (whatever its case). */
function installerEnv(path: string): NodeJS.ProcessEnv {
  const env: NodeJS.ProcessEnv = {};
  for (const [name, value] of Object.entries(process.env))
    if (name.toUpperCase() !== "PATH") env[name] = value;
  env.PYMTHEG_USER_PATH = process.env.PATH ?? "";
  env.PATH = path;
  return env;
}

export function upgradeCommand(args: readonly string[]): number {
  if (args.length) throw Error(`${identity.cli} upgrade takes no arguments`);
  const bundle = process.env.PYMTHEG_BUNDLE;
  const windows = process.platform === "win32";
  const installer =
    bundle && join(bundle, windows ? "install.ps1" : "install.sh");
  if (!installer || !existsSync(installer)) {
    process.stdout.write(
      `This ${identity.cli} was not installed by install.sh. With npm, upgrade with:\n` +
        `  npm install --global ${identity.cli}@latest\n` +
        `then refresh the agents it is added to with: ${identity.cli} install --refresh --yes\n` +
        `npm replaces the running version's files in place: restart agent sessions and Studio afterwards.\n` +
        `(A standalone install from install.sh keeps running sessions on their version until they end.)\n`,
    );
    return 1;
  }
  const host = installerHost(installer, windows);
  const installed = spawnSync(host.command, host.args, {
    stdio: "inherit",
    env: installerEnv(host.path),
  });
  if (installed.error) throw installed.error;
  if (installed.status !== 0) return installed.status ?? 1;
  // The installer moved the `current` link; run the new version's launcher.
  const current = join(
    bundle,
    "..",
    "..",
    "current",
    "bin",
    windows ? `${identity.cli}.cmd` : identity.cli,
  );
  const refreshed = spawnSync(current, ["install", "--refresh", "--yes"], {
    stdio: "inherit",
    shell: windows,
  });
  if (refreshed.error) throw refreshed.error;
  return refreshed.status ?? 1;
}
