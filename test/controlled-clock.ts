// SPDX-License-Identifier: MIT
import assert from "node:assert/strict";
/** A test owns every deadline; the host's scheduling speed cannot expire it. */
export function controlledClock() {
  let serial = 0;
  const callbacks = new Map<
    number,
    { callback: () => void; milliseconds: number }
  >();
  return {
    schedule(callback: () => void, milliseconds: number) {
      const id = ++serial;
      callbacks.set(id, { callback, milliseconds });
      return id;
    },
    cancel(id: number) {
      callbacks.delete(id);
    },
    fireNext() {
      const first = callbacks.entries().next().value;
      assert.ok(first, "Expected a scheduled deadline");
      callbacks.delete(first[0]);
      first[1].callback();
      return first[1].milliseconds;
    },
    get pending() {
      return callbacks.size;
    },
  };
}
