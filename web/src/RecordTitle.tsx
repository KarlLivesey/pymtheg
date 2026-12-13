// SPDX-License-Identifier: MIT
import type { RecordRow } from "../../src/studio/service-architecture-records";

export function RecordTitle({
  record,
  identifier,
}: {
  record: Pick<RecordRow, "kind" | "key" | "name" | "summary">;
  identifier?: string;
}) {
  const { name, kind, summary } = record;
  const key = identifier?.startsWith("plan:")
    ? identifier.slice(5)
    : record.key;
  if (!name.trim()) return key;
  // Section headings and generic types already include their identifiers.
  if (!key || name === key) return name;
  if ((kind === "heading" || kind === "type") && name.startsWith(key))
    return name;
  // A source signature is itself the key and already names the declaration.
  if (key === summary && key.includes(name)) return key;
  return (
    <>
      {name} <code className="record-key">{key}</code>
    </>
  );
}
