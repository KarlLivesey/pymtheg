// SPDX-License-Identifier: MIT
import type { ExplainedFinding } from "../../src/reporting/explain";
import { Button } from "./ui/Button";

/** In the place of the inputs, where no run of them could give a result. */
export const CannotTry = ({
  finding: { title, nextStep },
  onShow,
}: {
  finding: ExplainedFinding;
  onShow: () => void;
}) => (
  <section
    className="try-inputs"
    aria-label="Try inputs"
    tabIndex={-1}
    data-dialog-fallback=""
  >
    <h3>{title}</h3>
    <p>{nextStep}</p>
    <Button onClick={onShow}>Show it in the design</Button>
  </section>
);
