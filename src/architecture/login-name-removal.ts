// SPDX-License-Identifier: MIT
// `pymtheg history remove-login-name`: versions before 0.10.0 recorded each
// change of the design with the account's login name, which went into Git with
// it. It is never shown here: people paste what a command says.
import { existsSync, readdirSync, readFileSync } from "node:fs";
import { userInfo } from "node:os";
import { join } from "node:path";
import { readLocalTrust } from "../project/local-trust.js";
import { designFolder } from "../storage/layout.js";
import type { Origin } from "../storage/recorded-history.js";
import { originWithLoginName, unknownAuthor } from "../storage/writer.js";
import { planningExists, withWriteStore } from "./code-links-store.js";
import { fileName } from "./design-text.js";
import { tracksDesignChanges } from "./design-next.js";
import { withHistoryStore } from "./history-maintenance.js";
import {
  authorHere,
  everyChange,
  isSameOrigin,
  nameRows,
  originIn,
  rowsWith,
} from "./recorded-author.js";
import { exportDesignData } from "./store-design.js";

/** What `removeLoginName` did, or would do. */
export interface LoginNameRemoval {
  /** How many recorded changes carried the login name. */
  changes: number;
  /** Their files in the design folder. */
  files: string[];
  /** More with the same login name, recorded in another copy of the project:
   * each copy, on this computer too, has an identity of its own. */
  otherCopies: number;
  /** The name they carry instead; left out where Git has the login name too. */
  name?: string;
  /** Why no name of Git's stands there, if none does. */
  noName?: "not trusted" | "no name in Git";
  /** Git has the login name too: nothing would be another. */
  isSameName?: true;
  applied: boolean;
}
export interface RemovalOptions {
  /** The changes of other copies with the same login name too. Another person
   * can have the same one. */
  allCopies: boolean;
  /** "Unknown author" may stand there. */
  mayHaveNoName: boolean;
}
/** The login name to look for: the one this copy recorded with, or, in a copy
 * made with 0.10.0 or later, the account's, as other copies recorded it. Only
 * compared, never written or shown. */
function loginName(old: Origin | null): string | undefined {
  if (old) return old.author;
  try {
    return userInfo().username.trim() || undefined;
  } catch {
    // The account may have none.
    return undefined;
  }
}
/** What would be done, without a write, and without loading the folder. */
export async function previewLoginNameRemoval(
  root: string,
  { allCopies }: Pick<RemovalOptions, "allCopies">,
  signal: AbortSignal,
): Promise<LoginNameRemoval> {
  const old = originWithLoginName(root),
    login = loginName(old);
  const isOwn = (origin: Origin) => !!old && isSameOrigin(origin, old);
  const name = await authorHere(root);
  const isTrusted = (await readLocalTrust(root))?.trust === "trusted";
  const own = new Set<string>(),
    others = new Set<string>();
  const files: string[] = [];
  if (login !== undefined) {
    const history = join(root, designFolder, "history");
    // The folder first: of a branch or a pull, the store can hold less or more.
    const there = existsSync(history) ? readdirSync(history) : undefined;
    for (const file of there ?? []) {
      if (!file.endsWith(".json")) continue;
      const origin = originIn(readFileSync(join(history, file), "utf8"));
      if (origin?.author !== login) continue;
      (isOwn(origin) ? own : others).add(file);
      if (isOwn(origin) || allCopies)
        files.push(`${designFolder}/history/${file}`);
    }
    if (await planningExists(root))
      await withHistoryStore(root, false, signal, ({ db }) => {
        const inFolder = there
          ? new Set(exportDesignData(db).changes.map(({ id }) => id))
          : undefined;
        const ids = everyChange(db).filter((id) => !inFolder?.has(id));
        const has = (is: (origin: Origin) => boolean) =>
          rowsWith(db, is, ids).map(({ id }) => `${fileName(id)}.json`);
        for (const file of has(isOwn)) own.add(file);
        for (const file of has(({ author }) => author === login))
          if (!own.has(file)) others.add(file);
      });
  }
  return {
    changes: own.size + (allCopies ? others.size : 0),
    files: files.sort(),
    otherCopies: others.size,
    ...(login === name ? { isSameName: true as const } : { name }),
    ...(name === unknownAuthor && {
      noName: isTrusted
        ? ("no name in Git" as const)
        : ("not trusted" as const),
    }),
    applied: false,
  };
}
/**
 * Gives every change that this copy of the project recorded with the login
 * name the name of whoever works here now, in the store and in its file, as
 * one design save: what is stopped between the two, the next save finishes.
 * The change itself and its ID stay.
 */
export async function removeLoginName(
  root: string,
  options: RemovalOptions,
  signal: AbortSignal,
): Promise<LoginNameRemoval> {
  const before = await previewLoginNameRemoval(root, options, signal);
  const { name } = before,
    old = originWithLoginName(root),
    login = loginName(old);
  if (name === undefined) return before;
  const is = (origin: Origin) =>
    options.allCopies
      ? origin.author === login
      : !!old && isSameOrigin(origin, old);
  // Also with nothing left: a save that was cut off is finished by this one.
  const changes = await withWriteStore(root, { signal }, async (store) => {
    if (!store) return 0;
    const { db } = store;
    const rows = rowsWith(db, is, everyChange(db));
    if (!rows.length) return 0;
    if (before.noName && !options.mayHaveNoName)
      throw Error(
        "More was found than before the design was loaded. Nothing was changed; run the command again.",
      );
    await nameRows(store, rows, name, () => {
      if (!tracksDesignChanges(db)) return;
      const track = db.prepare(
        "INSERT OR IGNORE INTO design_text_changes VALUES (?)",
      );
      for (const { id } of rows) track.run(id);
    });
    return rows.length;
  });
  return { ...before, changes: changes || before.changes, applied: true };
}
