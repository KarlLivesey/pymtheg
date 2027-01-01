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
  listAgain,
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
  /** The list as it is now: another may have made or renamed one. */
  listAgain: () => Promise<readonly StudioFile[]>;
  sides: DesignsSides;
  /** One of the dialogs that all of Studio has. */
  isDialogOpen: boolean;
  openFile: (path: string) => Promise<unknown>;
}) {
  const [applied, setApplied] = useState(-1),
    asked = useRef(-1);
  const visible = shown === "designs";
  const due =
    visible && ask.address.view === "designs" && ask.count !== applied;
  const loaded = !!files;
  const answer = useEffectEvent(async () => {
    const { file: wanted, tab: view } = ask.address;
    const { count } = ask;
    const isView = view === "try" || analysisViews.some(([id]) => id === view);
    // Back from the text comes to the results one was at. What lies over the
    // design is what the address says: Back closes it, Forward opens it again.
    if (count || ask.address.over) showOver(ask.address.over?.split(" ")[0]);
    askPlace({
      was: {
        ...((isView || count) && { view: isView ? view! : "findings" }),
        // One of their views is only named while the results are open.
        ...((isView || count || ask.address.side) && {
          side: isView || ask.address.side === "results" ? "results" : "text",
        }),
      },
    });
    if (wanted) {
      asked.current = count;
      const isIn = (list: readonly StudioFile[]) =>
        list.some((f) => f.path === wanted);
      // Where the list cannot be read, opening it says what is wrong.
      const isListed =
        isIn(files ?? []) || (await listAgain().then(isIn, () => true));
      if (asked.current !== count) return;
      if (!isListed) onMissing(wanted);
      else if (missing || wanted !== file) await openFile(wanted);
    }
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
  // Made or brought back while its page says that it is not there.
  const isThere =
    !!missing && !!files?.some((f) => f.path === missing && f.exists !== false);
  const found = useEffectEvent(() => void openFile(missing));
  useEffect(() => {
    if (isThere) found();
  }, [isThere]);
  const lookAgain = useEffectEvent(() => {
    if (missing) void listAgain().catch(() => {});
  });
  useEffect(() => {
    const back = () => lookAgain();
    window.addEventListener("focus", back);
    return () => window.removeEventListener("focus", back);
  }, []);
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
        tab: side === "text" || tab === "findings" ? "" : tab,
        side: side === "text" ? "" : "results",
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
