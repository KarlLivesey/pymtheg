// SPDX-License-Identifier: MIT
// What a tab shows that has no session: it opens as soon as another tab of
// the same Studio lets it in, and says how to get in until then.
import { useEffect, useEffectEvent } from "react";
import { askForSession } from "./session";
import "./no-session.css";

export function NoSession({ onSession }: { onSession: () => void }) {
  const opened = useEffectEvent(onSession);
  useEffect(() => askForSession(() => opened()), []);
  return (
    <main className="no-session">
      <h1>This Studio session has ended</h1>
      <p>
        Open the address that <code>pymtheg studio</code> printed when it
        started, or start it again in the project’s folder. If Studio is still
        open in another tab, this one opens by itself.
      </p>
    </main>
  );
}
