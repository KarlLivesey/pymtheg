// SPDX-License-Identifier: MIT
/** Records looked up by ID from Studio, for a view that shows their names
 * or relationships: the overview carries counts, not every record. Each ID
 * is asked once per revision, in batches of up to 200. */
import { useCallback, useEffect, useRef, useState } from "react";
import type {
  ArchitectureEdge,
  ArchitectureEntity,
} from "../../src/architecture/schema";
import { api } from "./api";

export interface EntityLookup {
  /** The records looked up so far, and those that claim their identities. */
  byId: Map<string, ArchitectureEntity>;
  /** Relationships out of the records looked up so far. */
  edgesFrom: (id: string) => ArchitectureEdge[];
  /** Asks for these records (those not asked before). */
  need: (ids: Iterable<string | undefined>) => void;
  /** Resolves when these records have been looked up. */
  load: (ids: Iterable<string>) => Promise<ReadonlyMap<string, ArchitectureEntity>>;
}

export function useEntityLookup(revision: string | undefined): EntityLookup {
  const [byId, setById] = useState<Map<string, ArchitectureEntity>>(new Map());
  const [edges, setEdges] = useState<Map<string, ArchitectureEdge[]>>(
    new Map(),
  );
  const asked = useRef(new Map<string, Promise<void>>());
  const current = useRef(byId);
  current.current = byId;
  useEffect(() => {
    asked.current = new Map();
    setById(new Map());
    setEdges(new Map());
  }, [revision]);
  const load = useCallback(
    async (ids: Iterable<string>) => {
      if (!revision) return current.current;
      const all = [...new Set(ids)];
      const missing = all.filter((id) => !asked.current.has(id));
      for (let i = 0; i < missing.length; i += 200) {
        const batch = missing.slice(i, i + 200);
        const query = new URLSearchParams({ revision });
        for (const id of batch) query.append("id", id);
        const done = api("architecture/entities?" + query.toString()).then(
          (raw) => {
            const answer = raw as {
              revision: string;
              entities: ArchitectureEntity[];
              edges: ArchitectureEdge[];
            };
            if (answer.revision !== revision) return;
            setById((old) => {
              const next = new Map(old);
              for (const e of answer.entities) next.set(e.id, e);
              current.current = next;
              return next;
            });
            setEdges((old) => {
              const next = new Map(old);
              for (const id of batch) next.set(id, []);
              for (const e of answer.edges) next.get(e.from)?.push(e);
              return next;
            });
          },
        );
        for (const id of batch) asked.current.set(id, done);
      }
      await Promise.all(all.map((id) => asked.current.get(id)));
      return current.current;
    },
    [revision],
  );
  const need = useCallback(
    (ids: Iterable<string | undefined>) => {
      const wanted = [...ids].filter((id): id is string => !!id);
      if (wanted.some((id) => !asked.current.has(id)))
        void load(wanted).catch(() => {
          // A failed lookup leaves the IDs shown as they are.
        });
    },
    [load],
  );
  const edgesFrom = useCallback(
    (id: string) => edges.get(id) ?? [],
    [edges],
  );
  return { byId, edgesFrom, need, load };
}
