// SPDX-License-Identifier: MIT
// `pymtheg history remove-login-name`: versions before 0.10.0 recorded each
// change of the design with the account's login name, which went into Git with
// it. It is never shown here: people paste what a command says.
import { existsSync, readdirSync, readFileSync } from "node:fs";
import { userInfo } from "node:os";
import { basename, join } from "node:path";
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
    for (const file of existsSync(history) ? readdirSync(history) : []) {
      if (!file.endsWith(".json")) continue;
      const origin = originIn(readFileSync(join(history, file), "utf8"));
      if (origin?.author !== login) continue;
      (isOwn(origin) ? own : others).add(file);
      if (isOwn(origin) || allCopies)
        files.push(`${designFolder}/history/${file}`);
    }
    if (await planningExists(root))
      await withHistoryStore(root, false, signal, ({ db }) => {
        // A design kept in the folder can have no history there yet.
        const inFolder = existsSync(join(root, designFolder))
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
  const isOwn = (origin: Origin) => !!old && isSameOrigin(origin, old);
  const is = (origin: Origin) =>
    options.allCopies ? origin.author === login : isOwn(origin);
  /** The changes given the name, by their file's name: whether each is one of
   * this copy. */
  const done = new Map<string, boolean>();
  // Also with nothing left: a save that was cut off is finished by this one.
  await withWriteStore(root, { signal }, async (store) => {
    if (!store) return;
    const { db } = store;
    const rows = rowsWith(db, is, everyChange(db));
    if (!rows.length) return;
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
    for (const { id, text } of rows)
      done.set(`${fileName(id)}.json`, isOwn(originIn(text)!));
  });
  const history = join(root, designFolder, "history");
  // The files of a save that was cut off carried it before, and do not now.
  for (const path of before.files) {
    const file = basename(path);
    if (done.has(file) || !existsSync(join(history, file))) continue;
    const origin = originIn(readFileSync(join(history, file), "utf8"));
    if (origin && login !== undefined && origin.author !== login)
      done.set(file, isOwn({ ...origin, author: login }));
  }
  return {
    ...before,
    changes: done.size,
    files: [...done.keys()]
      .filter((file) => existsSync(join(history, file)))
      .map((file) => `${designFolder}/history/${file}`)
      .sort(),
    ...(options.allCopies && {
      otherCopies: [...done.values()].filter((isOfThis) => !isOfThis).length,
    }),
    applied: true,
  };
}
