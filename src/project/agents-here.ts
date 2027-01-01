// SPDX-License-Identifier: MIT
/** Which agents work in a checkout, or did: each server that one started leaves
 * its name there and the time, in a small file of its own that Git ignores, so
 * that Studio can say that it is connected. The name is the one it gave itself;
 * nobody checks it, and nothing decides by it. What cannot be read or written
 * is as if nobody had been here. */
import {
  existsSync,
  mkdirSync,
  readdirSync,
  readFileSync,
  renameSync,
  rmSync,
  writeFileSync,
} from "node:fs";
import { hostname } from "node:os";
import { dirname, join } from "node:path";
import { z } from "zod";
import type { AgentHere } from "../shared/agents.js";
import { hash } from "../shared/identity.js";
import { keepOutOfGit, storagePath } from "../storage/local.js";

/** How often a server says that it is still there. */
const saidEveryMs = 60_000;
/** One silent for longer is not said to be there now. A little more than the
 * time between two words, or it would come and go while it is there. */
const silentMs = saidEveryMs + 15_000;

const noteSchema = z.object({
  name: z.string().min(1).max(120),
  at: z.iso.datetime(),
  /** The server that is there; none once it has left. */
  server: z
    .object({
      pid: z.number().int(),
      host: z.string(),
      since: z.iso.datetime(),
    })
    .optional(),
});
type Note = z.infer<typeof noteSchema>;

const folderOf = (root: string) =>
  join(dirname(storagePath(root, "visit")), "agents");
const keyOf = (name: string) => hash(name.toLowerCase()).slice(0, 12);

function isAlive(pid: number) {
  try {
    process.kill(pid, 0);
    return true;
  } catch (error) {
    return (error as NodeJS.ErrnoException).code === "EPERM";
  }
}
const isOn = ({ at, server }: Note) =>
  !!server &&
  Date.now() - Date.parse(at) < silentMs &&
  (server.host !== hostname() || isAlive(server.pid));

function notesIn(folder: string): Map<string, Note> {
  const notes = new Map<string, Note>();
  try {
    for (const file of readdirSync(folder)) {
      if (!file.endsWith(".json")) continue;
      try {
        const { data } = noteSchema.safeParse(
          JSON.parse(readFileSync(join(folder, file), "utf8")),
        );
        if (data) notes.set(file, data);
      } catch {
        // Being replaced, or not one of these.
      }
    }
  } catch {
    // Nobody was here yet.
  }
  return notes;
}

/** Notes that `name` works here from now on, until what is given back is
 * called. */
export function agentWorksHere(root: string, name: string): () => void {
  const key = keyOf(name),
    own = `${key}.${process.pid}.json`,
    last = `${key}.json`;
  const since = new Date().toISOString();
  const write = (file: string, note: Note) => {
    // A folder that is no project yet is left as it is.
    if (!existsSync(storagePath(root, "settings"))) return;
    const folder = folderOf(root);
    mkdirSync(folder, { recursive: true });
    keepOutOfGit(folder);
    // Replaced as a whole: a reader finds the one or the other.
    const next = join(folder, `${file}.${process.pid}.tmp`);
    writeFileSync(next, JSON.stringify(note), { mode: 0o600 });
    renameSync(next, join(folder, file));
  };
  const say = () => {
    try {
      write(own, {
        name,
        at: new Date().toISOString(),
        server: { pid: process.pid, host: hostname(), since },
      });
    } catch {
      // Said again in a while.
    }
  };
  say();
  // One that ended without a word left its file: its time is all that counts.
  try {
    for (const [file, note] of notesIn(folderOf(root)))
      if (file.startsWith(`${key}.`) && file !== last && !isOn(note))
        rmSync(join(folderOf(root), file), { force: true });
  } catch {
    // It stays, and says no more than before.
  }
  const timer = setInterval(say, saidEveryMs);
  timer.unref();
  return () => {
    clearInterval(timer);
    try {
      write(last, { name, at: new Date().toISOString() });
      rmSync(join(folderOf(root), own), { force: true });
    } catch {
      // It falls silent.
    }
  };
}

/** Each agent once, those that are there now first, then the last one. */
export function agentsHere(root: string): AgentHere[] {
  const agents = new Map<string, AgentHere>();
  for (const note of notesIn(folderOf(root)).values()) {
    const { name, at } = note,
      known = agents.get(keyOf(name)),
      isLater = !known || known.at < at;
    // The last that started, of several.
    const since = [known?.since, isOn(note) ? note.server?.since : undefined]
      .filter((one) => one !== undefined)
      .sort()
      .at(-1);
    agents.set(keyOf(name), {
      name: isLater ? name : known.name,
      at: isLater ? at : known.at,
      isOn: since !== undefined,
      ...(since === undefined ? {} : { since }),
    });
  }
  return [...agents.values()].sort(
    (a, b) => Number(b.isOn) - Number(a.isOn) || b.at.localeCompare(a.at),
  );
}
