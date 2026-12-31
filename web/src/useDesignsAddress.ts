// SPDX-License-Identifier: MIT
// The design editor and its address: the open file and the analysis beside
// it. A file the project does not have is said, and no other is opened for it.
import {
  useEffect,
  useEffectEvent,
  useLayoutEffect,
  useRef,
  useState,
} from "react";
import type { StudioFile } from "../../src/studio/protocol";
import { analysisViews } from "./app-helpers";
import type { DesignsSides } from "./useDesignsSides";
import type { Places } from "./usePlaces";

export function useDesignsAddress({
  places: { ask, shown, onShown },
  file,
  files,
  missing,
  onMissing,
  sides: { side, isOneSided, view: tab, ask: askPlace, over, showOver },
  isDialogOpen,
  openFile,
}: {
  places: Places;
  /** The project's file last opened. */
  file: string;
  /** Undefined until the project is loaded. */
  files: readonly StudioFile[] | undefined;
  /** What the address names and the project does not have. */
  missing: string;
  onMissing: (path: string) => void;
  sides: DesignsSides;
  /** One of the dialogs that all of Studio has. */
  isDialogOpen: boolean;
  openFile: (path: string) => Promise<unknown>;
}) {
  const [applied, setApplied] = useState(-1);
  const visible = shown === "designs";
  const due =
    visible && ask.address.view === "designs" && ask.count !== applied;
  const loaded = !!files;
  const answer = useEffectEvent(async () => {
    const { file: wanted, tab: view } = ask.address;
    const { count } = ask;
    const isView = analysisViews.some(([id]) => id === view);
    // Back from the text comes to the results one was at. What lies over the
    // design is what the address says: Back closes it, Forward opens it again.
    if (count || ask.address.over) showOver(ask.address.over?.split(" ")[0]);
    askPlace({
      was: {
        ...((isView || count) && { view: isView ? view! : "findings" }),
        // With room for both, the results beside the steps are no step.
        ...(isOneSided &&
          (count || ask.address.side) && {
            side: ask.address.side === "text" ? "text" : "results",
          }),
      },
    });
    if (wanted && !files?.some((f) => f.path === wanted)) onMissing(wanted);
    else if (wanted && (missing || wanted !== file)) await openFile(wanted);
    setApplied(count);
  });
  useEffect(() => {
    if (!due || !loaded) return;
    let live = true;
    void Promise.resolve().then(() => (live ? answer() : undefined));
    return () => {
      live = false;
    };
  }, [due, loaded, ask.count]);
  // That the window has room for both now, or no longer, is no step.
  const isSplit = !isOneSided,
    wasSplit = useRef(isSplit);
  const say = useEffectEvent(() => {
    const isResized = wasSplit.current !== isSplit;
    wasSplit.current = isSplit;
    onShown(
      {
        view: "designs",
        file: missing || file,
        tab: tab === "findings" ? "" : tab,
        side: isOneSided && side === "text" ? side : "",
        // Back closes it, whatever it is, and stays here.
        over: [over, isDialogOpen && "dialog"].filter(Boolean).join(" "),
      },
      undefined,
      isResized ? "same" : undefined,
    );
  });
  useLayoutEffect(() => {
    if (visible && loaded && !due) say();
  }, [
    visible,
    loaded,
    due,
    file,
    missing,
    tab,
    side,
    isOneSided,
    over,
    isDialogOpen,
  ]);
}
