// SPDX-License-Identifier: MIT
// A view whose code is loaded the first time it is shown. While the code
// loads, and when loading it fails, the view's own frame says so; Retry
// loads it again. The rest of Studio is not affected either way.
import {
  Component,
  lazy,
  Suspense,
  useState,
  type ComponentType,
  type ReactNode,
} from "react";

interface FailureProps {
  failed: ReactNode;
  children: ReactNode;
}
/** Shows `failed` in place of a view whose code did not load. React catches
 * a render's failure only in a class component. */
class LoadFailure extends Component<FailureProps, { error: boolean }> {
  override state = { error: false };
  static getDerivedStateFromError() {
    return { error: true };
  }
  override render() {
    return this.state.error ? this.props.failed : this.props.children;
  }
}

/** The view `name` (as in "the code graph"): `pick`'s export of the module
 * `load` imports, loaded when first shown, in the frame its caller gives;
 * Retry loads it afresh. */
export function lazyView<M, P extends object>(
  name: string,
  load: () => Promise<M>,
  pick: (module: M) => (props: P) => ReactNode,
) {
  // A browser keeps a module that failed to load as failed, at its address:
  // a retry asks for that address afresh when the failure names it.
  let failed: string | undefined,
    retries = 0;
  const loaded = (again: boolean) =>
    lazy<ComponentType<P>>(async () => {
      try {
        const module =
          again && failed
            ? ((await import(
                /* @vite-ignore */ `${failed}?retry=${++retries}`
              )) as M)
            : await load();
        return { default: pick(module) };
      } catch (error) {
        failed =
          (error instanceof Error &&
            /\bhttps?:\/\/\S+?\.js\b/.exec(error.message)?.[0]) ||
          failed;
        throw error;
      }
    });
  // Once loaded, every later showing uses the loaded view at once.
  let current = loaded(false);
  return function LazyView({
    frame,
    ...props
  }: P & {
    /** The view's frame, around what shows while it loads or failed. */
    frame: (content: ReactNode) => ReactNode;
  }) {
    const [attempt, setAttempt] = useState(0);
    const Loaded = current;
    return (
      <LoadFailure
        key={attempt}
        failed={frame(
          <>
            <p role="alert">Couldn&apos;t load the {name} view.</p>
            <button
              type="button"
              onClick={() => {
                current = loaded(true);
                setAttempt((n) => n + 1);
              }}
            >
              Retry
            </button>
          </>,
        )}
      >
        <Suspense fallback={frame(<p role="status">Loading the {name}…</p>)}>
          <Loaded {...(props as P)} />
        </Suspense>
      </LoadFailure>
    );
  };
}
