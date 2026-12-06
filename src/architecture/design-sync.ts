// SPDX-License-Identifier: MIT
/** Keeps the committed design text (`design-text.ts`) and the planning store
 * together. After every design write the store's head documents and design
 * data are written to `.pymtheg/design/`, and the store records the digest of
 * the text it wrote. A folder whose digest differs from that record was
 * changed outside Pymtheg (a pull, a branch switch) since; it is left as it
 * is rather than overwritten. */
import { beginImmediate, withWriteLock } from "../storage/write-lock.js";
import {
  designText,
  designTextHash,
  readDesignText,
  writeDesignText,
  type DesignContent,
} from "./design-text.js";
import { exportDesignData } from "./store-design.js";
import {
  readStoreDocument,
  storeActiveRevisionId,
  storeDocumentPaths,
  type ArchitectureStore,
} from "./store.js";

const metaKey = "design-text";

/** The store's head documents and design data. */
export function storeDesignContent(store: ArchitectureStore): DesignContent {
  const head = storeActiveRevisionId(store);
  return {
    documents: head
      ? storeDocumentPaths(store, head).map((path) =>
          readStoreDocument(store, head, path),
        )
      : [],
    design: exportDesignData(store.db),
  };
}

/** Digest of the design text this store last wrote or read. */
export function recordedDesignTextHash(store: ArchitectureStore) {
  const value = store.db
    .prepare("SELECT value FROM meta WHERE key=?")
    .get(metaKey)?.value;
  return typeof value === "string" ? value : undefined;
}

export async function recordDesignTextHash(
  store: ArchitectureStore,
  digest: string,
) {
  await withWriteLock(store.db, () => {
    beginImmediate(store.db);
    try {
      store.db
        .prepare(
          "INSERT INTO meta VALUES(?,?) ON CONFLICT(key) DO UPDATE SET value=excluded.value",
        )
        .run(metaKey, digest);
      store.db.exec("COMMIT");
    } catch (error) {
      store.db.exec("ROLLBACK");
      throw error;
    }
  });
}

const empty = ({ documents, design }: DesignContent) =>
  !documents.length && Object.values(design).every((rows) => !rows.length);

/** Digest of the design folder with no design in it, as init makes it. */
const blankDesignText = () =>
  designTextHash(
    designText({
      documents: [],
      design: {
        planVersions: [],
        planVersionEntries: [],
        codeLinks: [],
        records: [],
        changes: [],
      },
    }),
  );

/** Writes the store's design to the text form after a write. Returns
 * "written", "unchanged", or "changed-outside" when the folder was changed
 * since this store last wrote it and so is not overwritten. */
export async function saveDesignText(store: ArchitectureStore) {
  const content = storeDesignContent(store);
  const current = await readDesignText(store.projectRoot);
  if (!current && empty(content)) return "unchanged" as const;
  const next = designText(content),
    digest = designTextHash(next);
  const recorded = recordedDesignTextHash(store);
  if (current) {
    const held = designTextHash(current);
    if (held === digest) {
      if (recorded !== digest) await recordDesignTextHash(store, digest);
      return "unchanged" as const;
    }
    // Text this store never wrote, or changed since it did, is kept; the
    // folder as init leaves it holds no design yet.
    if (held !== recorded && held !== blankDesignText())
      return "changed-outside" as const;
  }
  await writeDesignText(store.projectRoot, next, current);
  await recordDesignTextHash(store, digest);
  return "written" as const;
}
