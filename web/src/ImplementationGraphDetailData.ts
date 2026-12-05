// SPDX-License-Identifier: MIT
import { useEffect, useState } from "react";
import { api } from "./api";
import {
  graphPageSchema,
  type GraphPage,
} from "../../src/implementation/protocol";

/**
 * Loads what the selected record's detail shows: its retained plan source,
 * the source of the code chosen to link, and the code declarations to choose
 * from. Another record, view or link target starts its detail again.
 */
export function useImplementationDetail({
  selected,
  view,
  mode,
  planVersion,
  codeVersion,
  linkTarget,
  itemShown,
  setError,
}: {
  selected: string;
  /** Identifies the graph view and versions; another one resets the detail. */
  view: string;
  mode: "planned" | "existing" | "gaps";
  planVersion: string;
  codeVersion: string;
  linkTarget: string;
  /** Whether the selected record is on the current page. */
  itemShown: boolean;
  setError: (message: string) => void;
}) {
  const [inspectedLink, setInspectedLink] = useState("");
  const [codeChoices, setCodeChoices] = useState<GraphPage["items"]>([]);
  const [codeSearch, setCodeSearch] = useState("");
  const [codeOffset, setCodeOffset] = useState(0);
  const [codeNext, setCodeNext] = useState<number | null>(null);
  const [planDetail, setPlanDetail] = useState<GraphPage["detail"]>(null);
  const [codeDetail, setCodeDetail] = useState<GraphPage["detail"]>(null);
  const [reviewed, setReviewed] = useState(false);
  const [detailOffset, setDetailOffset] = useState(0);
  const [candidateOffset, setCandidateOffset] = useState(0);
  // Another selected record starts its detail from the beginning.
  const planDetailFor = JSON.stringify([selected, view]);
  const [shownPlanDetail, setShownPlanDetail] = useState(planDetailFor);
  if (shownPlanDetail !== planDetailFor) {
    setShownPlanDetail(planDetailFor);
    setInspectedLink("");
    setDetailOffset(0);
    setPlanDetail(null);
    setReviewed(false);
  }
  // Another link target starts its candidate detail from the beginning.
  const codeDetailFor = JSON.stringify([linkTarget, codeVersion]);
  const [shownCodeDetail, setShownCodeDetail] = useState(codeDetailFor);
  if (shownCodeDetail !== codeDetailFor) {
    setShownCodeDetail(codeDetailFor);
    setCandidateOffset(0);
    setCodeDetail(null);
    setReviewed(false);
  }
  useEffect(() => {
    if (!selected) return;
    const abort = new AbortController();
    void api(
      "implementation",
      {
        mode,
        planRevision: planVersion,
        ...(codeVersion ? { codeRevision: codeVersion } : {}),
        limit: 1,
        detailId: selected,
        characterOffset: detailOffset,
      },
      abort.signal,
    )
      .then((raw) => {
        if (!abort.signal.aborted)
          setPlanDetail(graphPageSchema.parse(raw).detail);
      })
      .catch((e) => {
        if (!abort.signal.aborted) setError(String(e));
      });
    return () => abort.abort();
  }, [selected, mode, planVersion, codeVersion, detailOffset, setError]);
  useEffect(() => {
    if (!linkTarget || !codeVersion) return;
    const abort = new AbortController();
    void api(
      "implementation",
      {
        mode: "existing",
        planRevision: planVersion,
        codeRevision: codeVersion,
        limit: 1,
        detailId: linkTarget,
        characterOffset: candidateOffset,
      },
      abort.signal,
    )
      .then((raw) => {
        if (!abort.signal.aborted)
          setCodeDetail(graphPageSchema.parse(raw).detail);
      })
      .catch((e) => {
        if (!abort.signal.aborted) setError(String(e));
      });
    return () => abort.abort();
  }, [linkTarget, codeVersion, planVersion, candidateOffset, setError]);
  useEffect(() => {
    if (!itemShown || mode === "existing" || !codeVersion) return;
    const abort = new AbortController();
    void api(
      "implementation",
      {
        mode: "existing",
        query: codeSearch,
        offset: codeOffset,
        limit: 20,
        codeRevision: codeVersion,
        ...(planVersion ? { planRevision: planVersion } : {}),
      },
      abort.signal,
    )
      .then((raw) => {
        const result = graphPageSchema.parse(raw);
        if (!abort.signal.aborted) {
          setCodeChoices(result.items);
          setCodeNext(result.nextOffset);
        }
      })
      .catch((e) => {
        if (!abort.signal.aborted) setError(String(e));
      });
    return () => abort.abort();
  }, [
    itemShown,
    selected,
    codeSearch,
    codeOffset,
    codeVersion,
    mode,
    planVersion,
    setError,
  ]);
  return {
    inspectedLink,
    setInspectedLink,
    codeChoices,
    codeSearch,
    setCodeSearch,
    codeOffset,
    setCodeOffset,
    codeNext,
    planDetail,
    codeDetail,
    reviewed,
    setReviewed,
    detailOffset,
    setDetailOffset,
    candidateOffset,
    setCandidateOffset,
  };
}

export type ImplementationDetail = ReturnType<typeof useImplementationDetail>;
