// SPDX-License-Identifier: MIT
// `pymtheg tickets`: how the names of tickets become addresses.
import { projectRoot } from "../architecture/code-links-store.js";
import {
  projectTickets,
  setTicketAddress,
  ticketPatterns,
} from "../project/ticket-addresses.js";

const usage = `Use: pymtheg tickets [--root DIRECTORY]
     pymtheg tickets address 'SHOP-*' 'https://tracker.example/browse/{name}' [--in-project] [--root DIRECTORY]
     pymtheg tickets address 'SHOP-*' --remove [--in-project] [--root DIRECTORY]`;
export async function ticketsCommand(args: readonly string[]): Promise<void> {
  const flags = new Set<string>(),
    words: string[] = [];
  let start: string | undefined;
  for (let i = 0; i < args.length; i++) {
    const arg = args[i]!;
    if (arg === "--root" && args[i + 1] && start === undefined)
      start = args[++i];
    else if (["--in-project", "--remove"].includes(arg)) flags.add(arg);
    else if (arg.startsWith("--")) throw Error(usage);
    else words.push(arg);
  }
  const root = await projectRoot(start),
    [sub, name, address] = words;
  const say = (...lines: string[]): void =>
    void process.stdout.write(lines.join("\n") + "\n");
  if (sub === undefined && !flags.size) {
    const patterns = await ticketPatterns(root, (error) => {
      process.exitCode = 3;
      process.stderr.write(`pymtheg: ${(error as Error).message}\n`);
    });
    return say(
      ...(patterns.length
        ? patterns.map(
            (one) =>
              `${one.name}  ${one.address}  (${one.from === "machine" ? "this machine" : "the project"})`,
          )
        : ["No addresses: tickets are shown by their names.", usage]),
    );
  }
  const isRemoved = flags.has("--remove"),
    from = flags.has("--in-project") ? "project" : "machine";
  if (sub !== "address" || !name || words.length !== (isRemoved ? 2 : 3))
    throw Error(usage);
  await setTicketAddress(root, from, name, isRemoved ? null : address!);
  say(
    `${name} ${isRemoved ? "has no address any more" : `leads to ${address}`}, ${
      from === "machine"
        ? "on this machine alone, in every worktree of this project."
        : `for everybody with this repository: ${projectTickets} goes into Git once you commit it.`
    }`,
  );
}
