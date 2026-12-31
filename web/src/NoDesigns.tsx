// SPDX-License-Identifier: MIT
import type { ReactNode } from "react";
import { basename } from "./app-helpers";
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

/** A link can name one that was renamed or removed, or never was here. */
export const NoSuchDesign = ({
  path,
  children,
}: {
  path: string;
  /** Where they do not stand beside it: the ones there are. */
  children: ReactNode;
}) => (
  <section className="no-designs" aria-label="Design">
    <Empty title={`There is no design ${basename(path)} here`}>
      <p>
        The link names <code>{path}</code>.
      </p>
    </Empty>
    {children}
  </section>
);
