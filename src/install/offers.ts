// SPDX-License-Identifier: MIT
// What Studio tells a person who connects an agent: which agents there are,
// the command that adds Pymtheg to one, and the entry to add by hand. It reads
// only; the command is what writes, when the person runs it.
import type { AgentOffer } from "../shared/agents.js";
import {
  configured,
  entryText,
  launchFor,
  olderVersion,
  shown,
} from "./entry.js";
import { thisPymtheg } from "./on-path.js";
import { installEnv, targets } from "./targets.js";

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
      callsItself: target.callsItself ?? target.id,
      isFound: target.detect(env),
      isAdded: (["global", "local"] as const).some((location) =>
        configured(target, location, env),
      ),
      starts: own.length ? null : olderVersion(target, env),
      remove: `${thisPymtheg()} uninstall --target ${target.id}`,
      refresh: `${thisPymtheg()} install --refresh --target ${target.id} --location global`,
      asks: target.asks ?? null,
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
