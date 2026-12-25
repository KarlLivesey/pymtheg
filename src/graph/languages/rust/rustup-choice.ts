// SPDX-License-Identifier: MIT
/**
 * Whether the toolchain rustup would run for a folder is the repository's
 * (D22). A program that is a rustup proxy, or a version manager's script in
 * front of one, starts whatever toolchain rustup chooses: from
 * RUSTUP_TOOLCHAIN, a toolchain file in the folder or above it, the user's
 * overrides or their default. Each is read from rustup's own files, without
 * starting it, and any of them leading into the checkout refuses: also when
 * rustup would take another first.
 */
import { readdirSync, readFileSync, realpathSync } from "node:fs";
import { dirname, isAbsolute, join, resolve } from "node:path";
import {
  insideCheckout,
  insideFolder,
  toolInsideCheckout,
  userHome,
} from "../../../project/repository-programs.js";
import { string } from "./cargo-manifest.js";
import { readToml, table } from "./toml.js";

type Environment = Readonly<Record<string, string | undefined>>;
export const toolchainInside = (path: string) =>
  `the Rust toolchain at ${path} is part of this repository; choose one outside it (RUSTUP_TOOLCHAIN, the toolchain file or rustup default)`;

export const rustupHome = (env: Environment) =>
  env.RUSTUP_HOME && isAbsolute(env.RUSTUP_HOME)
    ? env.RUSTUP_HOME
    : join(userHome(), ".rustup");
const textOf = (path: string) => {
  try {
    return readFileSync(path, "utf8").replace(/^\ufeff/, "");
  } catch {
    return undefined;
  }
};
export const rustupSettings = (env: Environment) =>
  readToml(textOf(join(rustupHome(env), "settings.toml")) ?? "");

/** What the toolchain files rustup finds first, from a folder upwards, name:
 * `rust-toolchain`, a name alone or as TOML, and `rust-toolchain.toml`. */
function filed(folder: string): string[] | "unreadable" {
  let from = folder;
  try {
    from = realpathSync(folder);
  } catch {
    /* not made yet: its folders above count */
  }
  for (let dir = from; ; dir = dirname(dir)) {
    const texts = ["rust-toolchain", "rust-toolchain.toml"].flatMap(
      (name) => textOf(join(dir, name)) ?? [],
    );
    const named: string[] = [];
    for (const text of texts) {
      const toml = readToml(text);
      const alone = text.trim();
      if (!toml && /\n|=/.test(alone)) return "unreadable";
      const { path, channel } = table(toml?.toolchain) ?? {};
      const [at, name] = [string(path), toml ? string(channel) : alone];
      if (at) named.push(resolve(dir, at));
      if (name) named.push(/[/\\]/.test(name) ? resolve(dir, name) : name);
    }
    if (texts.length || dirname(dir) === dir) return named;
  }
}

/** The reason not to start a Rust program in `folder`, if there is one. */
export function refusedToolchain(
  root: string,
  folder: string,
  env: Environment,
): string | undefined {
  const file = filed(folder);
  if (file === "unreadable")
    return "the Rust toolchain file cannot be read, so which toolchain it names is not known";
  const settings = rustupSettings(env);
  const named = [
    ...file,
    env.RUSTUP_TOOLCHAIN,
    string(settings?.default_toolchain),
  ];
  for (const [dir, toolchain] of Object.entries(
    table(settings?.overrides) ?? {},
  ))
    if (insideFolder(folder, dir)) named.push(string(toolchain));
  const toolchains = join(rustupHome(env), "toolchains");
  let installed: string[] = [];
  try {
    installed = readdirSync(toolchains);
  } catch {
    /* no rustup */
  }
  for (const name of named) {
    if (!name) continue;
    // A name stands for its folder, with a target after it or not.
    const folders = isAbsolute(name)
      ? [name]
      : installed
          .filter((each) => each === name || each.startsWith(`${name}-`))
          .map((each) => join(toolchains, each));
    // The folder itself, as written too: rustup takes libraries from beside
    // its programs. Or programs in it that lead into the checkout.
    for (const each of folders)
      if (
        insideCheckout(each, root) ||
        ["rustc", "cargo", "rust-analyzer"].some((tool) =>
          toolInsideCheckout(join(each, "bin", tool), root),
        )
      )
        return toolchainInside(each);
  }
  return undefined;
}
