// SPDX-License-Identifier: MIT
/**
 * C-55: the UTF-8 bytes of the stored JSON each decoded value came from (records,
 * a file's symbols, projection rows), so a reader that keeps them can count
 * their size without encoding them again. The store records them as it
 * decodes; the kept inputs read them.
 */
const storedSizes = new WeakMap<object, number>();
export const storedSize = (value: object): number | undefined =>
  storedSizes.get(value);
export const recordStoredSize = (value: object, bytes: number): void => {
  storedSizes.set(value, bytes);
};
