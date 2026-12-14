// SPDX-License-Identifier: MIT
import { lazy, Suspense, type ComponentProps } from "react";

function Unavailable() {
  return (
    <p className="architecture-workspace" role="alert">
      Could not load Architecture. Save any edits in the other views, then
      reload Studio to try again.
    </p>
  );
}

// Keep the rest of Studio mounted even if the module fails to load.
const ArchitectureView = lazy(() =>
  import("./ArchitectureView").then(
    (module) => ({ default: module.ArchitectureView }),
    () => ({ default: Unavailable }),
  ),
);

export function ArchitectureWorkspace(
  props: ComponentProps<typeof ArchitectureView>,
) {
  return (
    <Suspense
      fallback={
        <p className="architecture-workspace" role="status">
          Loading Architecture…
        </p>
      }
    >
      <ArchitectureView {...props} />
    </Suspense>
  );
}
