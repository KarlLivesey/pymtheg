// SPDX-License-Identifier: MIT
// A document that was open and is no longer there: said in its place.
import { useEffect, useRef, useState, type ReactNode } from "react";
import { useRead } from "../home/useRead";
import { Button } from "../ui/Button";
import { Empty } from "../ui/Empty";
import type { Gone } from "../ArchitectureViewData";
import { listed } from "./documents-of";
import { useDocumentTitles } from "./useDocumentTitles";

const isLost = () => document.activeElement === document.body;

export function GoneDocument({
  gone: { path, revision },
  kept,
  onShow,
  onList,
}: {
  gone: Gone;
  /** What was written on it and is not saved. */
  kept: ReactNode;
  onShow: () => void;
  onList: () => void;
}) {
  // An earlier version is kept, but not for ever: asked before it is said.
  const { value, error } = useRead<object>(
    `architecture/document?${new URLSearchParams({ revision, path })}`,
    revision,
  );
  // It is called what the list called it then.
  const titles = useDocumentTitles(revision, revision)?.titles ?? null;
  const name = titles && `“${listed(path, titles).title}” is gone`;
  // Whoever was in the document goes on in what stands in its place, and back
  // in its text once that is there again.
  const place = useRef<HTMLDivElement>(null);
  /** Whoever is elsewhere is told; who is led here hears it by that. */
  const [isTold] = useState(
    () =>
      document.activeElement !== document.body &&
      !document.activeElement?.closest(".architecture-detail"),
  );
  const isNamed = !!name;
  useEffect(() => {
    if (isNamed && isLost()) place.current?.focus();
  }, [isNamed]);
  useEffect(() => {
    return () => {
      if (isLost())
        document.querySelector<HTMLElement>(".document-reader")?.focus();
    };
  }, []);
  return (
    <>
      <p role="status" className="sr-only">
        {isTold && name}
      </p>
      <div ref={place} tabIndex={-1} className="gone-document">
        {name && (
          <Empty title={name}>
            <p>
              {path} was removed.
              {value && " An earlier version of the plan still has it."}
            </p>
            {value ? (
              <Button look="primary" onClick={onShow}>
                Show it as it was
              </Button>
            ) : (
              error && (
                <Button look="primary" onClick={onList}>
                  Show the documents
                </Button>
              )
            )}
          </Empty>
        )}
        {kept}
      </div>
    </>
  );
}
