// SPDX-License-Identifier: MIT
// Something in the plan has two versions, one saved here and one from the
// files: everything can be read, and nothing saved until a person keeps one.
import { useRead } from "./home/useRead";
import { Notice } from "./ui/Notice";

const named = 3;

export function TwoVersions({
  changes,
}: {
  /** Another number whenever the plan or its files changed. */
  changes: number;
}) {
  const { value } = useRead<{ names: string[] }>("design-waiting", changes);
  if (!value?.names.length) return null;
  const { names } = value;
  const more = names.length - named;
  return (
    <Notice level="danger" role="alert">
      Two versions of {names.slice(0, named).join(", ")}
      {more > 0 && ` and ${more.toLocaleString("en")} more`}: one was saved
      here, and a pull, a checkout or an editor changed the files. Everything
      can be read; saving waits until one is kept. In a terminal:{" "}
      <code>pymtheg plan keep saved</code> or{" "}
      <code>pymtheg plan keep files</code>.
    </Notice>
  );
}
