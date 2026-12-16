// SPDX-License-Identifier: MIT
import { lazy, Suspense, type FunctionComponent } from "react";

// Only fetch these views on first use. A slow or failed import leaves the
// rest of Studio mounted so the user can switch views and save other work.
function deferredView<Props extends object>(
  name: string,
  className: string,
  load: () => Promise<FunctionComponent<Props>>,
) {
  function Unavailable() {
    return (
      <p className={className} role="alert">
        Could not load {name}. Save any edits in the other views, then reload
        Studio to try again.
      </p>
    );
  }
  const View = lazy<FunctionComponent<Props>>(() =>
    load().then(
      (component) => ({ default: component }),
      () => ({ default: Unavailable }),
    ),
  );
  return function WorkspaceView(props: Props) {
    return (
      <Suspense
        fallback={
          <p className={className} role="status">
            Loading {name}…
          </p>
        }
      >
        <View {...props} />
      </Suspense>
    );
  };
}

export const ArchitectureWorkspace = deferredView(
  "Architecture",
  "architecture-workspace",
  async () => (await import("./ArchitectureView")).ArchitectureView,
);

export const SourcePane = deferredView(
  "the design editor",
  "source-pane",
  async () => (await import("./SourcePane")).SourcePane,
);
