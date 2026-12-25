// SPDX-License-Identifier: MIT
// What a tab shows that has no session: how to get in.
import { useEffect } from "react";
import { startWhenOpened } from "./session";
import "./no-session.css";

export function NoSession() {
  useEffect(() => startWhenOpened(), []);
  return (
    <main className="no-session">
      <h1>This Studio session has ended</h1>
      <p>
        Open the address that <code>pymtheg studio</code> printed when it
        started, or start it again in the project’s folder.
      </p>
    </main>
  );
}
