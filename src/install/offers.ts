// SPDX-License-Identifier: MIT
// What Studio tells a person who connects an agent: which agents there are,
// the command that adds Pymtheg to one, and the entry to add by hand. It reads
// only; the command is what writes, when the person runs it.
import { sep } from "node:path";
import { fileURLToPath } from "node:url";
import type { AgentOffer } from "../shared/agents.js";
import { identity } from "../shared/identity.js";
import { packageVersion } from "../shared/package-version.js";
import { configured, entryText, launchFor, shown } from "./entry.js";
import { onPath } from "./on-path.js";
import { installEnv, targets } from "./targets.js";

/** How this very Pymtheg is run from a shell: by its name where it is
 * installed, through npx at its version where a package manager only keeps it
 * for a while, else from the folder it was built in. */
function thisPymtheg(): string {
  if (onPath(identity.cli)) return identity.cli;
  const main = fileURLToPath(new URL("../cli/main.js", import.meta.url));
  if (main.split(sep).includes("node_modules"))
    return `npx -y ${identity.cli}@${packageVersion}`;
  return `node ${/^[\w./:@+-]+$/.test(main) ? main : JSON.stringify(main)}`;
}

export function agentOffers(
  project: string,
  /** What Studio itself was started with and `install` does not know: the entry
   * has it, and only by hand. */
  own: readonly string[] = [],
): AgentOffer[] {
  const env = installEnv(project);
  return targets.map((target) => {
    const launch = launchFor(target, env);
    return {
      id: target.id,
      name: target.name,
      isFound: target.detect(env),
      isAdded: (["global", "local"] as const).some((location) =>
        configured(target, location, env),
      ),
      command: own.length
        ? null
        : `${thisPymtheg()} install --target ${target.id} --location global`,
      file: shown(target.file("global", env)!, env),
      allows: target.permissions
        ? shown(target.permissions("global", env), env)
        : null,
      entry: entryText(target, { ...launch, args: [...launch.args, ...own] }),
    };
  });
}
