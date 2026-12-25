// SPDX-License-Identifier: MIT
// The design editor and its address: the open file and the analysis beside
// it. A file the project does not have leaves the one there is.
import { useEffect, useEffectEvent, useLayoutEffect, useState } from "react";
import type { StudioFile } from "../../src/studio/protocol";
import { analysisViews } from "./app-helpers";
import type { Places } from "./usePlaces";

export function useDesignsAddress({
  places: { ask, shown, onShown },
  file,
  files,
  tab,
  setTab,
  openFile,
}: {
  places: Places;
  /** The project's file last opened. */
  file: string;
  /** Undefined until the project is loaded. */
  files: readonly StudioFile[] | undefined;
  tab: string;
  setTab: (tab: string) => void;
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
    if (analysisViews.some(([id]) => id === view)) setTab(view!);
    else if (count) setTab("findings");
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
  const say = useEffectEvent(() =>
    onShown({ view: "designs", file, tab: tab === "findings" ? "" : tab }),
  );
  useLayoutEffect(() => {
    if (visible && loaded && !due) say();
  }, [visible, loaded, due, file, tab]);
}
