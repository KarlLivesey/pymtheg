// SPDX-License-Identifier: MIT
/**
 * Appends `item` to the list `groups` holds at `key`, in place: a copy per
 * item takes time that grows with the square of the group. Only for lists
 * nobody else holds yet; a list already handed out must be replaced instead.
 */
export function addToGroup<K, V>(groups: Map<K, V[]>, key: K, item: V): void {
  const group = groups.get(key);
  if (group) group.push(item);
  else groups.set(key, [item]);
}
