// SPDX-License-Identifier: MIT
import { useEffect, useState } from "react";
import { useChanged } from "./useChanged";

type SearchKey = "Enter" | "ArrowDown" | null;

/** Enter and Down start the read immediately. Remember which key to
 * handle when the first page arrives. */
export function useSearchSubmission(query: string, filtersChanged: boolean) {
  const [submittedKey, setKey] = useState<SearchKey>(null);
  const [typing, setTyping] = useState(false);
  const changed = useChanged([query]) || filtersChanged;
  if (changed) setKey(null);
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
    submittedKey,
    delaySearch: () => setTyping(true),
    setSubmittedKey: (key: SearchKey) => {
      if (key) setTyping(false);
      setKey(key);
    },
  };
}
