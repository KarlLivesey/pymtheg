// SPDX-License-Identifier: MIT
import ts from "typescript";

/**
 * Calls `said` each time any checker reports one of the compiler's messages:
 * observed through a read of the message, the compiler being unchanged. False
 * when the compiler has no such message to watch.
 */
export function watchMessage(key: string, said: () => void): boolean {
  const messages = (ts as unknown as { Diagnostics?: Record<string, unknown> })
    .Diagnostics;
  const message = messages?.[key];
  const own = messages && Object.getOwnPropertyDescriptor(messages, key);
  if (!message || !own?.configurable) return false;
  Object.defineProperty(messages, key, {
    get() {
      said();
      return message;
    },
    enumerable: true,
    configurable: true,
  });
  return true;
}

/**
 * Times any checker reported a body too large for flow analysis (TS2563).
 * The checker reports it exactly when it turns its own flow analysis off,
 * for every later question to it, whichever file asked. `watched` is false
 * when the compiler has no such message.
 */
export const flowLimit = { reports: 0, watched: false };
flowLimit.watched = watchMessage(
  "The_containing_function_or_module_body_is_too_large_for_control_flow_analysis",
  () => void flowLimit.reports++,
);
