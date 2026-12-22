// SPDX-License-Identifier: MIT
import ts from "typescript";

/**
 * Times any checker reported a body too large for flow analysis (TS2563).
 * The checker reports it exactly when it turns its own flow analysis off,
 * for every later question to it, whichever file asked. Observed through a
 * read of the message, the compiler being unchanged; `watched` is false
 * when the compiler has no such message to watch.
 */
export const flowLimit = { reports: 0, watched: watchFlowLimit() };
function watchFlowLimit(): boolean {
  const messages = (ts as unknown as { Diagnostics?: Record<string, unknown> })
    .Diagnostics;
  const key =
    "The_containing_function_or_module_body_is_too_large_for_control_flow_analysis";
  const message = messages?.[key];
  const own = messages && Object.getOwnPropertyDescriptor(messages, key);
  if (!message || !own?.configurable) return false;
  Object.defineProperty(messages, key, {
    get() {
      flowLimit.reports++;
      return message;
    },
    enumerable: true,
    configurable: true,
  });
  return true;
}
