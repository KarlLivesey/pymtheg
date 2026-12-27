// SPDX-License-Identifier: MIT
// The design editor and its address: the open file and the analysis beside
// it. A file the project does not have leaves the one there is.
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
  sides: { side, view: tab, ask: askPlace, over, isListBehind, closeOver },
  openFile,
}: {
  places: Places;
  /** The project's file last opened. */
  file: string;
  /** Undefined until the project is loaded. */
  files: readonly StudioFile[] | undefined;
  sides: DesignsSides;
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
    // Back from the text comes to the results one was at, and closes what lies
    // over the design; that opens by a press alone.
    if (count) closeOver();
    askPlace({
      was: {
        ...((isView || count) && { view: isView ? view! : "findings" }),
        ...((count || ask.address.side) && {
          side: ask.address.side === "text" ? "text" : "results",
        }),
      },
    });
    if (wanted && wanted !== file && files?.some((f) => f.path === wanted))
      await openFile(wanted);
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
  const isSplit = side === "both",
    wasSplit = useRef(isSplit);
  const say = useEffectEvent(() => {
    const isResized = wasSplit.current !== isSplit;
    wasSplit.current = isSplit;
    onShown(
      {
        view: "designs",
        file,
        tab: tab === "findings" ? "" : tab,
        side: side === "text" ? side : "",
        over: (isListBehind && over) || "",
      },
      undefined,
      isResized ? "same" : undefined,
    );
  });
  useLayoutEffect(() => {
    if (visible && loaded && !due) say();
  }, [visible, loaded, due, file, tab, side, over]);
}
