// SPDX-License-Identifier: MIT
import { lazy, Suspense, type FunctionComponent } from "react";
import { WhileUnread } from "./StudioAway";
import { Awaited } from "./ui/Awaited";

// Only fetch these views on first use. A slow or failed import leaves the
// rest of Studio mounted so the user can switch views and save other work.
function deferredView<Props extends object>(
  name: string,
  className: string,
  load: () => Promise<FunctionComponent<Props>>,
  /** What is said to be read while it comes: one goes on waiting for it. */
  what: string,
) {
  function Unavailable() {
    return (
      <WhileUnread>
        <p className={className} role="alert">
          Could not load {name}. Save any edits in the other views, then reload
          Studio to try again.
        </p>
      </WhileUnread>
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
          <div className={className}>
            <Awaited what={what} rows={8} error="" onRetry={() => {}} />
          </div>
        }
      >
        <View {...props} />
      </Suspense>
    );
  };
}

const architecture = async () =>
  (await import("./ArchitectureView")).ArchitectureView;
const sourcePane = async () => (await import("./SourcePane")).SourcePane;

/** Fetches them ahead, when there is time: a place that is first opened while
 * Studio does not answer could never be shown in this tab. */
export function fetchAhead() {
  const fetch = () => void Promise.allSettled([architecture(), sourcePane()]);
  if ("requestIdleCallback" in window) requestIdleCallback(fetch);
  else setTimeout(fetch, 500);
}

export const ArchitectureWorkspace = deferredView(
  "the plan",
  "architecture-workspace",
  architecture,
  "the plan",
);

export const SourcePane = deferredView(
  "the design editor",
  "source-pane",
  sourcePane,
  "the designs",
);
