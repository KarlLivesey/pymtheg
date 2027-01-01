// SPDX-License-Identifier: MIT
// `pymtheg trust`: list, revoke and extend this machine's trust answers.
import { resolve } from "node:path";
import { json } from "../shared/identity.js";
import { answeredBy } from "../shared/trust-words.js";
import type { CliRun } from "./main-run.js";
export async function trustCommand(run: CliRun): Promise<void> {
  const { args, wantsJson } = run;
  // D22: the user's trust answers, kept outside every checkout.
  const { listTrust, revokeTrust, trustFile, writeRustInputs } = await import(
    "../project/local-trust.js"
  );
  const { insideFolder } = await import("../project/repository-programs.js");
  // --format takes a value (text or json); every other argument is positional.
  const rest: string[] = [];
  for (let i = 1; i < args.length; i++)
    if (args[i] === "--format") {
      if (!["text", "json"].includes(args[i + 1] ?? ""))
        throw Error("Trust format must be text or json");
      i++;
    } else rest.push(args[i]!);
  if (rest[0] === "--revoke") {
    if (rest.length > 2)
      throw Error("Usage: pymtheg trust --revoke [DIRECTORY]");
    const target = resolve(rest[1] ?? ".");
    const removed = await revokeTrust(target);
    process.stdout.write(
      removed
        ? `Removed the trust answer for ${target}. The next init asks again; until then no build tool runs on it.\n`
        : `No trust answer is recorded for ${target}.\n`,
    );
  } else if (rest[0] === "--rust-inputs") {
    // C-109: this machine's declaration of prepared Rust compiler inputs
    // for one trusted checkout, copied from a file outside it; `none`
    // removes it. Nothing committed can declare them.
    if (rest.length < 2 || rest.length > 3)
      throw Error("Usage: pymtheg trust --rust-inputs FILE|none [DIRECTORY]");
    const target = resolve(rest[2] ?? ".");
    const { realpath, readFile } = await import("node:fs/promises");
    const root = await realpath(target);
    if (rest[1] === "none") {
      await writeRustInputs(root, undefined);
      process.stdout.write(
        `Removed the declared Rust compiler inputs for ${root}.\n`,
      );
    } else {
      const file = await realpath(resolve(rest[1]!));
      if (insideFolder(file, root))
        throw Error(
          "The Rust compiler inputs declaration must lie outside the checkout.",
        );
      const { rustInputs } = await import("../shared/config.js");
      let parsed: unknown;
      try {
        parsed = JSON.parse(await readFile(file, "utf8"));
      } catch {
        throw Error(`${file} is not a readable JSON declaration`);
      }
      const declared = rustInputs(parsed);
      await writeRustInputs(root, declared);
      process.stdout.write(
        wantsJson
          ? json({ root, rustInputs: declared })
          : `Recorded ${declared.gitlinks.length} declared Git link input(s)${declared.native ? " and native inputs" : ""} for ${root}. The Rust route verifies them before each use.\n`,
      );
    }
  } else if (rest.length === 0 || rest[0] === "--list") {
    const answers = await listTrust();
    if (wantsJson) process.stdout.write(json({ file: trustFile(), answers }));
    else
      process.stdout.write(
        [
          `Trust answers (${trustFile()}):`,
          ...(answers.length
            ? answers.map(
                (a) =>
                  `  ${a.trust === "trusted" ? "trusted    " : "source only"}  ${a.root}${a.by ? `  (answered by ${answeredBy(a.by)}, ${a.recorded.slice(0, 10)})` : ""}${a.rustInputs ? `  (Rust inputs: ${a.rustInputs.gitlinks.length} Git link(s)${a.rustInputs.native ? ", native" : ""})` : ""}`,
              )
            : ["  none"]),
          "",
        ].join("\n"),
      );
  } else
    throw Error(
      "Usage: pymtheg trust [--list] | pymtheg trust --revoke [DIRECTORY] | pymtheg trust --rust-inputs FILE|none [DIRECTORY]",
    );
}

/** Whether a project was set up here or above. */
export async function isSetUp(directory: string | undefined) {
  const { findWorkspace } = await import("../project/workspace.js");
  return !!(await findWorkspace(resolve(directory ?? ".")).catch(() => null));
}
/**
 * D22: before a CLI write initialises a project that was never set up
 * (`plan`, `link requirement`), its trust answer, got as `pymtheg init` gets
 * it: asked on a terminal, otherwise source only, and said so.
 */
export async function initialiseForCliWrite(
  directory: string | undefined,
  signal: AbortSignal,
): Promise<void> {
  if (await isSetUp(directory)) return;
  const { initializeWorkspace } = await import("../project/workspace.js");
  const start = resolve(directory ?? ".");
  const { askTrust } = await import("../project/trust.js");
  const asked = process.stdin.isTTY && process.stderr.isTTY;
  const trust = asked
    ? await askTrust(process.stdin, process.stderr, signal)
    : "source-only";
  if (!asked)
    process.stderr.write(
      "No terminal to ask whether you trust this repository, so recorded source only (pymtheg trust --revoke, then pymtheg init --trust, changes it).\n",
    );
  await initializeWorkspace(start, undefined, {
    trust,
    ...(asked ? { by: { kind: "command line" } } : {}),
  });
}
