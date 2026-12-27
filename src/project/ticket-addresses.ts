// SPDX-License-Identifier: MIT
/** Where the patterns for tickets' addresses are kept: on this machine, for one
 * project in all its worktrees, or in the project for everybody. Not in its
 * settings, which an earlier release refuses with a field it does not know. */
import { randomUUID } from "node:crypto";
import {
  lstat,
  mkdir,
  readFile,
  rename,
  rm,
  writeFile,
} from "node:fs/promises";
import { dirname, join } from "node:path";
import { z } from "zod";
import { json } from "../shared/identity.js";
import {
  addressesSchema,
  patternSchema,
  wrongAddress,
  type TicketPattern,
} from "../shared/ticket-address.js";
import { userConfigDirectory } from "./local-trust.js";
import { insideFolder } from "./repository-programs.js";
import { readWorkspace } from "./workspace.js";

export const projectTickets = ".pymtheg/tickets.json";
const schema = z
  .object({
    schema: z.literal("pymtheg.tickets/v1"),
    addresses: addressesSchema,
  })
  .strict();
type Addresses = z.infer<typeof addressesSchema>;

async function fileOf(root: string, from: TicketPattern["from"]) {
  if (from === "project") return join(root, projectTickets);
  const project = (await readWorkspace(root))?.id,
    kept = userConfigDirectory();
  // A configuration inside the checkout is the repository's, not the user's.
  return project === undefined || insideFolder(kept, root)
    ? undefined
    : join(kept, "tickets", `${project}.json`);
}
async function read(file: string): Promise<Addresses> {
  try {
    const info = await lstat(file);
    if (!info.isFile() || info.size > 65536)
      throw Error("not a file of at most 64 KiB");
    return schema.parse(JSON.parse(await readFile(file, "utf8"))).addresses;
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code === "ENOENT") return {};
    throw Error(
      `${file} holds no addresses of tickets that can be read. Mend or remove it; nothing was changed.`,
      { cause: error },
    );
  }
}
/** All that count here. A file that cannot be read gives none: tickets are then
 * names alone, and `pymtheg tickets` says why. */
export async function ticketPatterns(
  root: string,
  onProblem: (error: unknown) => void = () => {},
): Promise<TicketPattern[]> {
  const patterns: TicketPattern[] = [];
  for (const from of ["machine", "project"] as const)
    try {
      const file = await fileOf(root, from);
      for (const [name, address] of Object.entries(
        file ? await read(file) : {},
      ))
        patterns.push({ name, address, from });
    } catch (error) {
      onProblem(error);
    }
  return patterns;
}

/** Gives a pattern its address, or takes it away (null). Returns the file. */
export async function setTicketAddress(
  root: string,
  from: TicketPattern["from"],
  name: string,
  address: string | null,
): Promise<string> {
  const nothing = "Nothing was changed.";
  if (!patternSchema.safeParse(name).success)
    throw Error(
      `${JSON.stringify(name)} is no pattern: a ticket's name with one star, such as SHOP-*. ${nothing}`,
    );
  const wrong = address === null ? undefined : wrongAddress(address);
  if (wrong) throw Error(`The address ${wrong}. ${nothing}`);
  if (!(await readWorkspace(root)))
    throw Error(`This project is not set up: pymtheg init. ${nothing}`);
  const file = await fileOf(root, from);
  if (!file)
    throw Error(
      `Your own Pymtheg configuration lies in this project, so it is not yours alone. ${nothing}`,
    );
  const addresses = await read(file);
  if (address === null) {
    if (!Object.hasOwn(addresses, name))
      throw Error(`There is no address for ${name} there. ${nothing}`);
    delete addresses[name];
  } else addresses[name] = address;
  await mkdir(dirname(file), { recursive: true, mode: 0o700 });
  const staged = join(dirname(file), `.${randomUUID()}.tmp`);
  try {
    await writeFile(staged, json({ schema: "pymtheg.tickets/v1", addresses }), {
      flag: "wx",
      mode: from === "machine" ? 0o600 : 0o644,
    });
    await rename(staged, file);
  } finally {
    await rm(staged, { force: true });
  }
  return file;
}
