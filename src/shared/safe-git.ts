// SPDX-License-Identifier: MIT
/**
 * D22: what Pymtheg learns from Git about a folder, by trust.
 *
 * Untrusted (unanswered or source only): no Git process is started at all.
 *
 * Trusted: Git may run, and \`safeGit\` still keeps the folder's own
 * configuration from naming a program, as defence in depth. The folder's
 * configuration is listed first (parsing it starts nothing); each key that
 * can run a command is then overridden through GIT_CONFIG_COUNT,
 * GIT_CONFIG_KEY_n and GIT_CONFIG_VALUE_n, which keep key and value apart
 * (a \`-c key=value\` argument splits at the first "=", which a filter driver's
 * own name may contain). If the listing does not finish with exit 0 within
 * its limit, Git is not run.
 */
import { runProcess, type ProcessResult } from "../backends/process.js";
import { toolOnPath, userEnvironment } from "../project/repository-programs.js";

/** Keys that can name a command, and the value that disables each. */
const fixed: [string, string][] = [
  ["core.fsmonitor", "false"],
  ["core.hooksPath", "/dev/null"],
  ["core.pager", "cat"],
  ["core.sshCommand", ""],
  ["core.gitProxy", ""],
  ["core.editor", ""],
  ["sequence.editor", ""],
  ["credential.helper", ""],
  ["diff.external", ""],
  ["uploadpack.packObjectsHook", ""],
  ["gpg.program", ""],
  ["safe.bareRepository", "explicit"],
];
/** Keys of the folder's configuration that name a command to run. */
const executing =
  /^(filter\..+\.(clean|smudge|process)|diff\..+\.(textconv|command)|pager\..+|merge\..+\.driver)$/is;
/** The most configuration the listing may print before Git is refused. */
const LISTING_LIMIT = 8 * 1024 * 1024;

const environment = (
  user: NodeJS.ProcessEnv,
  pairs: [string, string][],
): NodeJS.ProcessEnv => {
  const env: NodeJS.ProcessEnv = {
    ...user,
    GIT_PAGER: "cat",
    PAGER: "cat",
    GIT_TERMINAL_PROMPT: "0",
    GIT_OPTIONAL_LOCKS: "0",
    GIT_EXTERNAL_DIFF: "",
    GIT_ASKPASS: "",
    SSH_ASKPASS: "",
    GIT_CONFIG_COUNT: String(pairs.length),
  };
  pairs.forEach(([key, value], i) => {
    env[`GIT_CONFIG_KEY_${i}`] = key;
    env[`GIT_CONFIG_VALUE_${i}`] = value;
  });
  return env;
};

/**
 * Runs \`git <args>\` in \`cwd\` with the folder's configuration unable to name
 * a program. For a trusted folder only. Null when the configuration could
 * not be listed completely: then no Git ran.
 */
export async function safeGit(
  args: readonly string[],
  options: {
    cwd: string;
    signal?: AbortSignal;
    timeoutMs?: number;
    maxBytes: number;
  },
): Promise<ProcessResult | null> {
  // Never one inside the folder, which is the repository's code.
  const checkout = { root: options.cwd, trusted: true };
  const git = toolOnPath("git", checkout);
  if (!git) return null;
  const user = userEnvironment(checkout, [git]);
  const run = (argv: string[], pairs: [string, string][], maxBytes: number) =>
    runProcess(git, argv, {
      cwd: options.cwd,
      ...(options.timeoutMs === undefined
        ? {}
        : { timeoutMs: options.timeoutMs }),
      maxBytes,
      env: environment(user, pairs),
      ...(options.signal ? { signal: options.signal } : {}),
    });
  const listed = await run(
    ["config", "--includes", "--null", "--name-only", "--list"],
    fixed,
    LISTING_LIMIT,
  );
  if (listed.kind !== "exited" || listed.code !== 0) return null;
  const named = [
    ...new Set(listed.stdout.split("\0").filter((key) => executing.test(key))),
  ];
  return run(
    [...args],
    [...fixed, ...named.map((key): [string, string] => [key, ""])],
    options.maxBytes,
  );
}
