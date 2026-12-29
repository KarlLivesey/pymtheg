// SPDX-License-Identifier: MIT
// A document that was open and is no longer there: said in its place.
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
  return (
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
  );
}
