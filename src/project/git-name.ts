// SPDX-License-Identifier: MIT
/** The name Git has for whoever works here, in a trusted project. */
export async function nameInGit(root: string, signal: AbortSignal) {
  const { readLocalTrust } = await import("./local-trust.js");
  if ((await readLocalTrust(root))?.trust !== "trusted") return undefined;
  const { safeGit } = await import("../shared/safe-git.js");
  const found = await safeGit(["config", "--get", "user.name"], {
    cwd: root,
    signal,
    timeoutMs: 10_000,
    maxBytes: 4096,
  });
  return found?.kind === "exited" && found.code === 0
    ? found.stdout.trim().slice(0, 120) || undefined
    : undefined;
}
