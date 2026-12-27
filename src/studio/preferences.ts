// SPDX-License-Identifier: MIT
/** How someone likes Studio to look, whatever the project: kept in the user's
 * own configuration, not in the browser, which keeps what it stores by the
 * port and Studio takes another at each start. The page comes with them
 * (`pageFor`), so its first picture is already the chosen one. */
import { mkdirSync, readFileSync, readlinkSync, realpathSync } from "node:fs";
import { dirname, join, resolve } from "node:path";
import { z } from "zod";
import { userConfigDirectory } from "../project/local-trust.js";
import { atomicWrite } from "../reporting/publish.js";
import { hash, json } from "../shared/identity.js";
import { body } from "./server-http.js";
import type { StudioRoute } from "./server-http.js";
import { StudioError } from "./errors.js";

const theme = z.enum(["system", "light", "dark"]),
  rail = z.enum(["open", "folded"]);
/** Each unset while nothing was chosen. */
const preferencesSchema = z.object({
  theme: theme.optional().catch(undefined),
  rail: rail.optional().catch(undefined),
});
type Preferences = z.infer<typeof preferencesSchema>;
const changeSchema = z
  .object({ theme: theme.optional(), rail: rail.optional() })
  .strict();

const file = () => join(userConfigDirectory(), "studio.json");

/** The file itself where the name is a link (settings kept with others): it
 * is replaced, and the link stays. */
function target(): string {
  try {
    return realpathSync(file());
  } catch {
    // Not there yet; a link may say where it is to be.
    try {
      return resolve(dirname(file()), readlinkSync(file()));
    } catch {
      return file();
    }
  }
}

function read(): Preferences {
  try {
    return preferencesSchema.parse(JSON.parse(readFileSync(file(), "utf8")));
  } catch {
    // None chosen yet, or a file that cannot be read: as Studio comes.
    return {};
  }
}

/** The page with the choices on its root element, and with a mark of the
 * project: a tab keeps by it what was typed there (web/src/tab-store.ts). It is
 * the same at every start, and says nothing of where the project is. */
export function pageFor(root: string, page: string): string {
  const chosen = Object.entries(read())
    .filter(([, value]) => value)
    .map(([name, value]) => ` data-${name}="${value}"`)
    .join("");
  const project = hash(`Studio, a tab of ${root}`).slice(0, 16);
  return page.replace(/<html\b/, `<html data-project="${project}"${chosen}`);
}

/** Changes are written one after another: each keeps what the others chose. */
let writing: Promise<void> = Promise.resolve();
function change(chosen: Preferences): Promise<void> {
  const next = writing.then(async () => {
    mkdirSync(userConfigDirectory(), { recursive: true, mode: 0o700 });
    const to = target();
    mkdirSync(dirname(to), { recursive: true });
    await atomicWrite(to, json({ ...read(), ...chosen }));
  });
  writing = next.catch(() => {});
  return next;
}

export async function preferencesRoute({
  req,
  url,
  send,
}: StudioRoute): Promise<boolean> {
  if (req.method !== "POST" || url.pathname !== "/api/preferences")
    return false;
  const chosen = changeSchema.safeParse(await body(req));
  if (!chosen.success) throw new StudioError(400, "Unknown preference");
  await change(chosen.data);
  return send({ kept: true });
}
