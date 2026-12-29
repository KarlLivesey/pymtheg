// SPDX-License-Identifier: MIT
import { lazy, Suspense, type FunctionComponent } from "react";
import { WhileUnread } from "./StudioAway";

// Only fetch these views on first use. A slow or failed import leaves the
// rest of Studio mounted so the user can switch views and save other work.
function deferredView<Props extends object>(
  name: string,
  className: string,
  load: () => Promise<FunctionComponent<Props>>,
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
          <WhileUnread>
            <p className={className} role="status">
              Loading {name}…
            </p>
          </WhileUnread>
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
  "Architecture",
  "architecture-workspace",
  architecture,
);

export const SourcePane = deferredView(
  "the design editor",
  "source-pane",
  sourcePane,
);
