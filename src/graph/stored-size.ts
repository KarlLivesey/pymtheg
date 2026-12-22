// SPDX-License-Identifier: MIT
/**
 * C-55: the UTF-8 bytes of the stored JSON each decoded record came from, so a
 * reader that keeps them can count their size without encoding them again. The
 * store records them as it decodes; the kept inputs read them.
 */
const storedSizes = new WeakMap<object, number>();
export const storedSize = (value: object): number | undefined =>
  storedSizes.get(value);
export const recordStoredSize = (value: object, bytes: number): void => {
  storedSizes.set(value, bytes);
};

/**
 * About how many bytes `value` takes, without encoding it: its strings'
 * lengths and a fixed cost per object, list, field and number. Infinite for
 * a value JSON text would change or refuse (an undefined field, a class
 * instance, nesting too deep to walk), which only its text stands for.
 */
export function jsonSize(value: unknown): number {
  try {
    return sizeOf(value);
  } catch (error) {
    if (error instanceof RangeError) return Infinity;
    throw error;
  }
}
/** The bytes of a reference, and of what every object or string has besides. */
const REFERENCE = 8,
  HEADER = 24;
function sizeOf(value: unknown): number {
  if (typeof value === "string") return HEADER + value.length;
  if (value === null || typeof value === "boolean") return 0;
  if (typeof value === "number") return Number.isFinite(value) ? 0 : Infinity;
  if (typeof value !== "object") return Infinity;
  let bytes = HEADER;
  if (Array.isArray(value))
    for (const item of value) bytes += REFERENCE + sizeOf(item);
  else if (Object.getPrototypeOf(value) !== Object.prototype) return Infinity;
  else
    for (const key in value)
      bytes += REFERENCE + sizeOf((value as Record<string, unknown>)[key]);
  return bytes;
}
