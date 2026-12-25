// SPDX-License-Identifier: MIT
/** When someone last had Studio open on a checkout, for "since you were here".
 * It is kept with the checkout, not in the browser: Studio takes another port
 * each time it starts, and a browser keeps what it stores by the port. A
 * convenience: what cannot be read or written is as if nobody had been here. */
import {
  existsSync,
  mkdirSync,
  readFileSync,
  renameSync,
  writeFileSync,
} from "node:fs";
import { dirname } from "node:path";
import { z } from "zod";
import { storagePath } from "../storage/local.js";

/** So long without a Studio tab open is an absence: coming back after it, one
 * has not seen what changed meanwhile. A reload is none. */
export const absenceMs = 30 * 60 * 1000;
/** A clock is set right by this much at most; a time further ahead was never
 * one. */
const clockSetBackMs = 5 * 60 * 1000;
/** How often being here is written down. */
const notedEveryMs = 60 * 1000;

const visitSchema = z.object({
  /** The last moment someone was here. */
  seen: z.number(),
  /** The last moment of the visit before this one. */
  before: z.number().nullable(),
});
type Visit = z.infer<typeof visitSchema>;

/** The visit going on at `now`, after the one kept. */
export function visitAt(kept: Visit | null, now: number): Visit {
  if (!kept || kept.seen - now > clockSetBackMs)
    return { seen: now, before: null };
  return {
    seen: Math.max(now, kept.seen),
    before: now - kept.seen >= absenceMs ? kept.seen : kept.before,
  };
}

const visits = new Map<string, { visit: Visit; written: number }>();

/** Someone is here now. Returns when they were before, as an ISO time. */
export function here(root: string, now = Date.now()): string | null {
  let known = visits.get(root);
  if (!known)
    visits.set(root, (known = { visit: read(root, now), written: 0 }));
  else known.visit = visitAt(known.visit, now);
  if (now - known.written >= notedEveryMs) {
    known.written = now;
    write(root, known.visit);
  }
  const { before } = known.visit;
  return before === null ? null : new Date(before).toISOString();
}

/** Studio closes, or its last tab does. */
export function leave(root: string) {
  const known = visits.get(root);
  if (known) write(root, known.visit);
}

function read(root: string, now: number): Visit {
  let kept: Visit | null = null;
  try {
    kept = visitSchema.parse(
      JSON.parse(readFileSync(storagePath(root, "visit"), "utf8")),
    );
  } catch {
    // Never here before, or not to be read.
  }
  return visitAt(kept, now);
}
function write(root: string, visit: Visit) {
  try {
    // A folder that is no project yet is left as it is.
    if (!existsSync(storagePath(root, "settings"))) return;
    const file = storagePath(root, "visit");
    mkdirSync(dirname(file), { recursive: true });
    // Replaced as a whole: a reader finds the one or the other.
    const next = `${file}.${process.pid}.tmp`;
    writeFileSync(next, JSON.stringify(visit), { mode: 0o600 });
    renameSync(next, file);
  } catch {
    // Not kept: the next visit is as a first one.
  }
}
