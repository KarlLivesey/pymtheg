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
  registered.add(cache as unknown as WeakMap<object, unknown>);
  return cache;
}

/** Every registered cache. */
export const ownedCaches = (): ReadonlySet<WeakMap<object, unknown>> =>
  registered;
