// SPDX-License-Identifier: MIT
// A small lockfile with explicit registry dependencies for graph fixtures,
// and a Cargo home holding the registry source of chosen lock entries.
import { createHash } from "node:crypto";
import { mkdir, mkdtemp, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
/** A locked package: [name, version, its implementation's [name, version]]. */
export type MacroLockPackage = [string, string, [string, string]?];
export function macroLock(
  packages: readonly MacroLockPackage[],
  ownerVersion = "0.0.0",
): string {
  const packageRow = (
    name: string,
    version: string,
    dependencies: readonly string[] | undefined,
    source: boolean,
  ) =>
    `[[package]]\nname=${JSON.stringify(name)}\nversion=${JSON.stringify(version)}\n` +
    (dependencies?.length
      ? `dependencies=${JSON.stringify(dependencies)}\n`
      : "") +
    (source
      ? `source="registry+https://github.com/rust-lang/crates.io-index"\n`
      : "");
  return (
    "version=4\n" +
    packageRow(
      "app",
      ownerVersion,
      packages.map(([name]) => name),
      false,
    ) +
    packages
      .map(
        ([name, version, implementation]) =>
          packageRow(
            name,
            version,
            implementation && [implementation[0]],
            true,
          ) + (implementation ? packageRow(...implementation, [], true) : ""),
      )
      .join("")
  );
}

/**
 * Points CARGO_HOME at a registry holding `packages` ([name, version,
 * files]) for this test; `pin(lock)` adds their checksums to a lockfile.
 * Cargo is kept offline meanwhile, however the test is run: a package
 * missing from this registry is never downloaded into it.
 */
export async function registrySource(
  t: { after(fn: () => Promise<void>): void },
  packages: readonly [string, string, Record<string, string>][],
): Promise<{ pin(lock: string): string }> {
  const home = await mkdtemp(join(tmpdir(), "pymtheg-cargo-home-"));
  const previous = {
    CARGO_HOME: process.env.CARGO_HOME,
    CARGO_NET_OFFLINE: process.env.CARGO_NET_OFFLINE,
  };
  process.env.CARGO_HOME = home;
  process.env.CARGO_NET_OFFLINE = "true";
  t.after(async () => {
    for (const [name, value] of Object.entries(previous))
      if (value === undefined) delete process.env[name];
      else process.env[name] = value;
    await rm(home, { recursive: true, force: true });
  });
  const checksums = new Map<string, string>();
  for (const [name, version, files] of packages) {
    const archive = `${name}-${version} archive`;
    checksums.set(
      `${name}@${version}`,
      createHash("sha256").update(archive).digest("hex"),
    );
    const cache = join(home, "registry/cache/index");
    await mkdir(cache, { recursive: true });
    await writeFile(join(cache, `${name}-${version}.crate`), archive);
    for (const [path, text] of Object.entries({ ".cargo-ok": "", ...files })) {
      const at = join(home, "registry/src/index", `${name}-${version}`, path);
      await mkdir(dirname(at), { recursive: true });
      await writeFile(at, text);
    }
  }
  return {
    pin: (lock) =>
      lock.replace(
        /name="([^"]+)"\nversion="([^"]+)"\n/g,
        (row, name: string, version: string) =>
          checksums.has(`${name}@${version}`)
            ? `${row}checksum="${checksums.get(`${name}@${version}`)}"\n`
            : row,
      ),
  };
}
