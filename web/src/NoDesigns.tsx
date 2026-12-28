// SPDX-License-Identifier: MIT
import { Button } from "./ui/Button";
import { Empty } from "./ui/Empty";

/** Designs without one. */
export const NoDesigns = ({ onNew }: { onNew: () => void }) => (
  <section className="no-designs" aria-label="Design">
    <Empty title="No designs yet">
      <p>
        A design works out one decision before it is code, and is checked while
        you write it.
      </p>
      <Button look="primary" onClick={onNew}>
        Start a design
      </Button>
    </Empty>
  </section>
);
