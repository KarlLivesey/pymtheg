// SPDX-License-Identifier: MIT
import type { SourceEditPreview } from "../../src/editing/interface-data";

// Shows the source edits a declaration or lifecycle change would make.
export function DeclarationEditorPreview({
  preview,
  editingResource,
}: {
  preview: SourceEditPreview;
  editingResource: boolean;
}) {
  return (
    <section
      aria-label={
        editingResource ? "Lifecycle edit preview" : "New declaration preview"
      }
    >
      <h3>
        {editingResource
          ? "Review the lifecycle changes"
          : "Review what will be added"}
      </h3>
      {editingResource && (
        <>
          <h4>Affected components</h4>
          <ul>
            {preview.affected.map((item) => (
              <li key={item.symbolId}>{item.name}</li>
            ))}
          </ul>
          <p>
            {preview.affectedComplete
              ? "All consumers in the checked project were considered."
              : "Impact is incomplete; recheck the current project before relying on it."}
          </p>
        </>
      )}
      {preview.notices?.map((notice, i) => (
        <p key={i}>{notice}</p>
      ))}
      <pre>{preview.edits.map((edit) => edit.text).join("\n")}</pre>
    </section>
  );
}
