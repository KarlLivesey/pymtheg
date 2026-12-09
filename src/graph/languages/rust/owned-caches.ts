// SPDX-License-Identifier: MIT
/**
 * Caches a module keeps outside the resolver, keyed by an object of a run
 * (the resolver, its dependency reader). Each is registered here, so the
 * setup guard (setup-surface.ts) can compare what setup left in them.
 */
const registered = new Set<WeakMap<object, unknown>>();

/** A new cache keyed by a run's object, registered for the setup guard. */
export function ownedCache<K extends object, V>(): WeakMap<K, V> {
  const cache = new WeakMap<K, V>();
  registered.add(cache);
  return cache;
}

/** Every registered cache. */
export const ownedCaches = (): ReadonlySet<WeakMap<object, unknown>> =>
  registered;

/**
 * A module-level table the resolver fills lazily from static data (the
 * shipped standard-library table): `read` gives it as it stands, `clear`
 * empties it, and the next use builds it again.
 */
export interface ModuleTable {
  name: string;
  read: () => unknown;
  clear: () => void;
}
const tables: ModuleTable[] = [];

/** Registers a module-level table (see ModuleTable) for the setup guard. */
export function moduleTable(
  name: string,
  read: () => unknown,
  clear: () => void,
): void {
  tables.push({ name, read, clear });
}

/** Every registered module-level table. */
export const moduleTables = (): readonly ModuleTable[] => tables;
