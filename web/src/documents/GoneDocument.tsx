// SPDX-License-Identifier: MIT
// A document that was open and is no longer there: said in its place.
import { useEffect, useRef } from "react";
import { useRead } from "../home/useRead";
import { Button } from "../ui/Button";
import { Empty } from "../ui/Empty";

export interface Gone {
  path: string;
  title: string;
  /** The version it was read from. */
  revision: string;
}

export function GoneDocument({
  gone: { path, title, revision },
  onShow,
  onList,
}: {
  gone: Gone;
  onShow: () => void;
  onList: () => void;
}) {
  // An earlier version is kept, but not for ever: asked before it is said.
  const { value, error } = useRead<object>(
    `architecture/document?${new URLSearchParams({ revision, path })}`,
    revision,
  );
  // Whoever was in the document goes on in what stands in its place, and back
  // in its text once that is there again.
  const place = useRef<HTMLDivElement>(null);
  useEffect(() => {
    const isLost = () => document.activeElement === document.body;
    if (isLost()) place.current?.focus();
    return () => {
      if (isLost())
        document.querySelector<HTMLElement>(".document-reader")?.focus();
    };
  }, []);
  return (
    <div ref={place} tabIndex={-1} role="status" className="gone-document">
      <Empty title={`\u201c${title}\u201d is gone`}>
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
    </div>
  );
}
