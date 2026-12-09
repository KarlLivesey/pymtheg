// SPDX-License-Identifier: MIT
/** One visually primary action per view. The task the user opened last (a
 * form, a confirmation) holds it; closing that task hands it back to the
 * one opened before, and with none open the view's default action holds
 * it. Outside a scope every action keeps its own primary style. */
import {
  createContext,
  useContext,
  useEffect,
  useId,
  useMemo,
  useState,
  type ReactNode,
} from "react";

interface Scope {
  /** The open task holding the primary action, the newest last. */
  open: readonly string[];
  claim: (key: string) => void;
  release: (key: string) => void;
}

const OneActionScope = createContext<Scope | null>(null);

export function OneAction({ children }: { children: ReactNode }) {
  const [open, setOpen] = useState<readonly string[]>([]);
  // Stable, so a task's clean-up runs only when it goes away.
  const actions = useMemo(
    () => ({
      claim: (key: string) =>
        setOpen((o) => [...o.filter((k) => k !== key), key]),
      release: (key: string) => setOpen((o) => o.filter((k) => k !== key)),
    }),
    [],
  );
  const scope = useMemo<Scope>(() => ({ open, ...actions }), [open, actions]);
  return (
    <OneActionScope.Provider value={scope}>{children}</OneActionScope.Provider>
  );
}

/** A task that takes the primary action while it is open. `primary` says
 * whether its action is the primary one; `idle` that no task is open, so
 * the view's default action is. */
export function useOneAction() {
  const scope = useContext(OneActionScope);
  const key = useId();
  const release = scope?.release;
  // A task that goes away while open gives the primary action back.
  useEffect(() => () => release?.(key), [release, key]);
  if (!scope)
    return { primary: true, idle: true, claim: () => {}, release: () => {} };
  return {
    primary: scope.open.at(-1) === key,
    idle: scope.open.length === 0,
    claim: () => scope.claim(key),
    release: () => scope.release(key),
  };
}
