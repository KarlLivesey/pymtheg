// SPDX-License-Identifier: MIT
/** Records looked up by ID from Studio, for a view that shows their names:
 * the overview carries counts, not every record. Each ID is asked once per
 * revision, in batches of up to 200. */
import { useCallback, useRef, useState } from "react";
import type { ArchitectureEntity } from "../../src/architecture/schema";
import { api, readUntilAnswered } from "./api";

export interface EntityLookup {
  /** The records looked up so far, and those that claim their identities. */
  byId: Map<string, ArchitectureEntity>;
  /** Those asked for whose answer is still to come. */
  waits: ReadonlySet<string>;
  /** Asks for these records (those not asked before). */
  need: (ids: Iterable<string | undefined>) => void;
}

const none = new Map<string, ArchitectureEntity>();

/** The record with this ID, or those that were all given it. */
async function askEntities(
  revision: string,
  id: string,
  read = (path: string) => api(path),
) {
  const query = new URLSearchParams({ revision, id });
  const answer = (await read("architecture/entities?" + query.toString())) as {
    entities: ArchitectureEntity[];
  };
  return answer.entities;
}

/** Resolve only the requested identity, never a competing definition. */
export const lookupEntity = async (
  revision: string,
  id: string,
  signal?: AbortSignal,
) =>
  (
    await askEntities(revision, id, (path) => api(path, undefined, signal))
  ).find((entity) => entity.id === id);

/** Whether one has this ID, none, or several that were given it, so that none
 * of them has it alone. Where that cannot be read it is taken for one: reading
 * the record itself says what is so, or that it cannot be read. */
export async function whoHas(
  revision: string,
  id: string,
): Promise<"one" | "several" | "none"> {
  const found = await askEntities(revision, id, (path) =>
    readUntilAnswered(path, new AbortController().signal),
  ).catch(() => null);
  if (!found) return "one";
  return found.some((entity) => entity.id === id)
    ? "one"
    : found.some((entity) => entity.conflictOf === id)
      ? "several"
      : "none";
}

export function useEntityLookup(revision: string | undefined): EntityLookup {
  const [found, setFound] = useState<{
    revision: string | undefined;
    byId: Map<string, ArchitectureEntity>;
  }>({ revision, byId: none });
  const [waits, setWaits] = useState<ReadonlySet<string>>(new Set());
  const asked = useRef<{ revision: string | undefined; ids: Set<string> }>({
    revision: undefined,
    ids: new Set(),
  });
  const need = useCallback(
    (ids: Iterable<string | undefined>) => {
      if (!revision) return;
      if (asked.current.revision !== revision)
        asked.current = { revision, ids: new Set() };
      const known = asked.current.ids;
      const missing = [...new Set(ids)].filter(
        (id): id is string => !!id && !known.has(id),
      );
      for (const id of missing) known.add(id);
      if (missing.length) setWaits((old) => new Set([...old, ...missing]));
      for (let i = 0; i < missing.length; i += 200) {
        const part = missing.slice(i, i + 200);
        const query = new URLSearchParams({ revision });
        for (const id of part) query.append("id", id);
        api("architecture/entities?" + query.toString())
          .then((raw) => {
            const answer = raw as {
              revision: string;
              entities: ArchitectureEntity[];
            };
            if (answer.revision !== revision) return;
            setFound((old) => {
              const next = new Map(old.revision === revision ? old.byId : none);
              for (const e of answer.entities) next.set(e.id, e);
              return { revision, byId: next };
            });
          })
          .catch(() => {
            // A failed lookup leaves the IDs shown as they are.
          })
          .finally(() =>
            setWaits(
              (old) => new Set([...old].filter((id) => !part.includes(id))),
            ),
          );
      }
    },
    [revision],
  );
  // The names of the revision before stay until those of this one are there.
  return { byId: found.byId, waits, need };
}
