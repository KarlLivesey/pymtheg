// SPDX-License-Identifier: MIT
// `pymtheg upgrade`: for a standalone install (install.sh / install.ps1),
// runs the installer the bundle carries, which installs the latest release
// (or PYMTHEG_VERSION) with the same PYMTHEG_* settings, then refreshes the
// agent entries `pymtheg install` made. An npm install is upgraded with npm.
import { spawnSync } from "node:child_process";
import { existsSync } from "node:fs";
import { join } from "node:path";
import { identity } from "../shared/identity.js";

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
        `then refresh the agents it is added to with: ${identity.cli} install --refresh --yes\n`,
    );
    return 1;
  }
  const installed = windows
    ? spawnSync(
        "powershell",
        ["-NoProfile", "-ExecutionPolicy", "Bypass", "-File", installer],
        { stdio: "inherit" },
      )
    : spawnSync("sh", [installer], { stdio: "inherit" });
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
