// SPDX-License-Identifier: MIT
import "./waits-count.css";

/** How many things wait for whoever is here, on the name of the place that has
 * them. The control says it in its description, so that its name stays. */
export const WaitsCount = ({ waits = 0 }: { waits?: number | undefined }) =>
  waits > 0 && (
    <span className="waits-count" aria-hidden="true">
      {waits > 99 ? "99+" : waits}
    </span>
  );
