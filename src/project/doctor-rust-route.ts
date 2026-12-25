// SPDX-License-Identifier: MIT
// `pymtheg doctor`'s view of the Rust toolchain route (C-43, D21, D22): whether
// indexing this checkout will upgrade Rust links with rust-analyzer, and if
// not, why and what would make it run. Nothing is installed.
import { existsSync } from "node:fs";
import { join } from "node:path";
import { loadConfig } from "./config.js";
import { readLocalTrust, toolchainWorkDirectory } from "./local-trust.js";
import { graphToolchains, trustState } from "../shared/config.js";

export interface RouteCheck {
  name: "Rust toolchain route";
  status: "ready" | "missing";
  detail: string;
}

const name = "Rust toolchain route";

/**
 * Undefined unless the checkout has a root Cargo.toml. Version probes run
 * only on a checkout trusted on this machine, as an index would run them.
 */
export async function rustRouteCheck(
  root: string,
  signal?: AbortSignal,
): Promise<RouteCheck | undefined> {
  if (!existsSync(join(root, "Cargo.toml"))) return undefined;
  let setting: boolean | string | undefined;
  let trust: string;
  try {
    const { config } = await loadConfig(root);
    const local = await readLocalTrust(root);
    trust = trustState(config, local);
    setting = graphToolchains(config, local).rust;
  } catch (error) {
    return {
      name,
      status: "missing",
      detail: `Rust links are source-only: the settings cannot be read (${error instanceof Error ? error.message : String(error)})`,
    };
  }
  if (trust !== "trusted")
    return {
      name,
      status: "missing",
      detail: `Rust links are source-only: this checkout is ${trust} on this machine, so no build tool runs (pymtheg init asks whether to trust it)`,
    };
  if (setting === undefined)
    return {
      name,
      status: "missing",
      detail:
        "Rust links are source-only: graph.toolchain.rust is false in the settings",
    };
  const { installation } = await import(
    "../graph/languages/rust/toolchain-install.js"
  );
  const install = await installation(
    setting,
    process.env,
    join(toolchainWorkDirectory(root), "rust"),
    { root, checkout: root },
    signal,
  );
  if ("unavailable" in install)
    return {
      name,
      status: "missing",
      detail: `Rust links are source-only: ${install.unavailable}`,
    };
  return {
    name,
    status: "ready",
    detail: `${install.analyzerVersion} with ${install.rustcVersion}: indexing upgrades Rust links (graph.toolchain.rust: false turns this off)`,
  };
}
