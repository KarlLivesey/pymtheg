// SPDX-License-Identifier: MIT
/** How someone likes Studio to look, and which address opens their own editor,
 * whatever the project: kept in the user's
 * own configuration, not in the browser, which keeps what it stores by the
 * port and Studio takes another at each start. The page comes with them
 * (`pageFor`), so its first picture is already the chosen one. */
import { mkdirSync, readFileSync, readlinkSync, realpathSync } from "node:fs";
import { stat } from "node:fs/promises";
import { dirname, join, resolve } from "node:path";
import { z } from "zod";
import { userConfigDirectory } from "../project/local-trust.js";
import { readWorkspace } from "../project/workspace.js";
import { atomicWrite } from "../reporting/publish.js";
import { editorTrouble } from "../shared/editor-address.js";
import { hash, json } from "../shared/identity.js";
import { body } from "./server-http.js";
import type { StudioRoute } from "./server-http.js";
import { StudioError } from "./errors.js";

const theme = z.enum(["system", "light", "dark"]),
  rail = z.enum(["open", "folded"]),
  /** Empty for none. */
  editor = z.string().refine((address) => !address || !editorTrouble(address));
/** Each unset while nothing was chosen. */
const preferencesSchema = z.object({
  theme: theme.optional().catch(undefined),
  rail: rail.optional().catch(undefined),
  editor: editor.optional().catch(undefined),
});
type Preferences = z.infer<typeof preferencesSchema>;
const changeSchema = z
  .object({
    theme: theme.optional(),
    rail: rail.optional(),
    editor: editor.optional(),
  })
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

/** A mark of a project, by which a tab keeps what was typed there
 * (web/src/tab-store.ts): the same at every start, and it says nothing of where
 * the project is. It is made of both, where that is and its ID: two worktrees
 * share the ID, and another project can be put in the place of one. One that has
 * no ID yet goes by the folder itself. */
export async function markOf(root: string): Promise<string> {
  const id =
    (await readWorkspace(root).catch(() => null))?.id ??
    (await stat(root).then(
      ({ ino }) => `folder ${ino}`,
      () => "",
    ));
  return hash(`Studio, a tab of ${root}\n${id}`).slice(0, 16);
}
const inMarkup = (text: string) =>
  text.replace(/[&"<>]/g, (sign) => `&#${sign.charCodeAt(0)};`);
/** The page with the choices, and the project's mark, on its root element. */
export function pageFor(project: string, page: string): string {
  const chosen = Object.entries(read())
    .filter(([, value]) => value)
    .map(([name, value]) => ` data-${name}="${inMarkup(value!)}"`)
    .join("");
  return page.replace(
    /<html\b/,
    () => `<html data-project="${project}"${chosen}`,
  );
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
