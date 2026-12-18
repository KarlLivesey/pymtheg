// SPDX-License-Identifier: MIT
import { useEffect, useState } from "react";
import { useChanged } from "./useChanged";

/** Delay only edits in the search field. Enter starts the read immediately
 * and asks navigation to focus the first result when it arrives. */
export function useSearchSubmission(query: string, filtersChanged: boolean) {
  const [submitted, setSubmission] = useState(false);
  const [typing, setTyping] = useState(false);
  const changed = useChanged([query]) || filtersChanged;
  if (changed) setSubmission(false);
  if (typing && (filtersChanged || !query.trim())) setTyping(false);

  // Aborting a request cannot stop a scan already running on the server.
  useEffect(() => {
    if (!typing) return;
    const timer = setTimeout(() => setTyping(false), 200);
    return () => clearTimeout(timer);
  }, [typing, query]);

  return {
    changed,
    typing,
    submitted,
    delaySearch: () => setTyping(true),
    setSubmitted: (value: boolean) => {
      if (value) setTyping(false);
      setSubmission(value);
    },
  };
}
