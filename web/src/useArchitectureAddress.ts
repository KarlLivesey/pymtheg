// SPDX-License-Identifier: MIT
// The records view and its address: shows what an address asks for once the
// design is loaded, and reports what is shown once nothing is under way, so
// that no half-opened state becomes a step in the browser's history.
import { useEffect, useEffectEvent, useLayoutEffect, useState } from "react";
import { writeAddress, type Address } from "./address";
import type { Ask } from "./useAddress";

export function useArchitectureAddress({
  ask,
  visible,
  ready,
  settled,
  address,
  apply,
  onShown,
}: {
  /** An address of this view the browser asked for. */
  ask: Ask | undefined;
  visible: boolean;
  /** The design is loaded and nothing is being saved. */
  ready: boolean;
  /** Nothing is being opened. */
  settled: boolean;
  /** What is shown now. */
  address: Address;
  apply: (address: Address, first: boolean) => void;
  onShown: (address: Address) => void;
}) {
  const [applied, setApplied] = useState(-1);
  const due = !!ask && ask.count !== applied;
  const answer = useEffectEvent(() => {
    if (!ask) return;
    setApplied(ask.count);
    apply(ask.address, ask.count === 0);
  });
  useEffect(() => {
    if (!due || !ready) return;
    let live = true;
    void Promise.resolve().then(() => live && answer());
    return () => {
      live = false;
    };
  }, [due, ready]);
  const said = writeAddress(address);
  const say = useEffectEvent(() => onShown(address));
  useLayoutEffect(() => {
    if (visible && ready && settled && !due) say();
  }, [visible, ready, settled, due, said]);
}
