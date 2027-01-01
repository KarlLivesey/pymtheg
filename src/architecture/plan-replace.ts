// SPDX-License-Identifier: MIT
// Changes several planning records in one save, whichever documents hold them:
// one version of the plan, which is taken back as one.
import { RequestError } from "../shared/request-error.js";
import { editArchitectureDocument } from "./edits.js";
import { pageText } from "./plan-pages.js";
import { planSchema, type PlanItem } from "./schema.js";
import {
  readStoreDocument,
  storeRecordSide,
  type ArchitectureStore,
} from "./store.js";

/** These records as a version of the plan has them, by their IDs in it
 * (`R1`), each with the document it is in. None for an ID that is not there,
 * or that several have. */
export function planItemsAt(
  store: ArchitectureStore,
  revision: string,
  ids: readonly string[],
): Map<string, { item: PlanItem; path: string }> {
  const view = storeRecordSide(store, revision)?.side.view,
    inDocument = new Map<string, string[]>();
  for (const id of new Set(ids)) {
    const path = view?.entity("plan:" + id)?.document;
    if (path) inDocument.set(path, [...(inDocument.get(path) ?? []), id]);
  }
  const found = new Map<string, { item: PlanItem; path: string }>();
  for (const [path, wanted] of inDocument) {
    const { items } = planAt(store, revision, path);
    for (const id of wanted) {
      const [item, another] = items.filter((one) => one.id === id);
      if (item && !another) found.set(id, { item, path });
    }
  }
  return found;
}
const planAt = (store: ArchitectureStore, revision: string, path: string) =>
  planSchema.parse(JSON.parse(readStoreDocument(store, revision, path).text));

/** Saves these in the place of the records with their IDs in `head`, which is
 * the plan as it is: all of them, or none. */
export async function replacePlanItems(
  store: ArchitectureStore,
  head: string,
  items: readonly PlanItem[],
  { label, source }: { label: string; source: string },
  signal: AbortSignal,
) {
  const now = planItemsAt(
      store,
      head,
      items.map(({ id }) => id),
    ),
    inDocument = new Map<string, Map<string, PlanItem>>();
  for (const item of items) {
    const path = now.get(item.id)?.path;
    if (path === undefined)
      throw new RequestError(
        409,
        `${item.id} is not in the plan any more, or several records have that ID. Nothing was saved.`,
      );
    const of = inDocument.get(path) ?? new Map<string, PlanItem>();
    inDocument.set(path, of.set(item.id, item));
  }
  const texts = new Map<string, string>();
  for (const [path, changed] of inDocument) {
    const plan = planAt(store, head, path);
    texts.set(
      path,
      pageText(
        plan,
        plan.items.map((item) => changed.get(item.id) ?? item),
      ),
    );
  }
  const [first] = texts;
  if (!first) throw new RequestError(400, "Choose at least one record.");
  return editArchitectureDocument(
    store,
    head,
    ...first,
    label,
    signal,
    false,
    undefined,
    source,
    (documents) =>
      documents.map((document) => {
        const text = texts.get(document.path);
        return text === undefined ? document : { path: document.path, text };
      }),
  );
}
