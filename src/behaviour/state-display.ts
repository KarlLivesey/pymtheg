// SPDX-License-Identifier: MIT
/** The values of a machine's states as its design writes them, for what is said
 * of a broken rule; a report keeps those of the engines, to be replayed. The engines check scalars: a list is its
 * places and their count (machine-lists.ts), a duration the number of clock
 * steps (machine-time.ts). */
import type { Machine } from "../language/ast.js";
import { formatDuration } from "../language/lexer.js";
import type { Scalar } from "../shared/operators.js";

type Values = Record<string, Scalar>;

/** `declared` is the machine with what it is composed of, not lowered yet. */
export function valuesAsWritten(declared: Machine, values: Values): Values {
  const states = new Map(declared.states.map((s) => [s.name, s]));
  const written: Values = {};
  for (const [name, value] of Object.entries(values)) {
    const whole = name.replace(/(\[[^\]]*\]|\.count)$/, "");
    const state = states.get(name) ?? states.get(whole);
    if (state?.length) {
      const count = Number(values[`${whole}.count`]);
      written[whole] ??=
        `[${Array.from({ length: count }, (_, i) => String(values[`${whole}[${i}]`])).join(", ")}]`;
    } else if (
      state?.type.name === "Duration" &&
      declared.clock &&
      typeof value === "bigint"
    ) {
      const time = value * declared.clock.step;
      written[name] =
        state.timer && state.max !== null && time > state.max
          ? `more than ${formatDuration(state.max)}`
          : time === 0n
            ? "0s"
            : formatDuration(time);
    } else written[name] = value;
  }
  return written;
}
