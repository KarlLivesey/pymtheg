// SPDX-License-Identifier: MIT
// What differs between the two texts of a file, in the reader's words: of a
// record the fields that are not the same, of any other file its text.

export interface Differing {
  label: string;
  /** Each side's value; null where that side has none. */
  saved: string | null;
  files: string | null;
  /** The side that left it as both had it: the change is the other's. */
  asBefore?: "saved" | "files" | undefined;
  /** As both last had it, where it is known. */
  before?: string | undefined;
}

const labels: Record<string, string> = {
  title: "Title",
  detail: "Description",
  acceptance: "Done when",
  status: "Status",
  kind: "Type",
  owner: "Owner",
  parent: "Part of",
  links: "Connections",
  evidence: "Evidence",
  location: "Where it is to be",
  requires: "Built by",
  group: "Group in the version",
  state: "State in the version",
  reason: "Reason",
};

type Fields = Record<string, unknown>;
const fieldsOf = (text: string | null): Fields | null => {
  if (text === null) return {};
  try {
    const value: unknown = JSON.parse(text);
    return value && typeof value === "object" && !Array.isArray(value)
      ? (value as Fields)
      : null;
  } catch {
    return null;
  }
};

const isLink = (value: unknown): value is { kind: string; target: string } =>
  !!value && typeof value === "object" && "kind" in value && "target" in value;

/** A field's value as it is read, not as it is stored. */
function said(value: unknown): string {
  if (value === undefined || value === null || value === "") return "";
  if (Array.isArray(value))
    return value
      .map((one) =>
        isLink(one)
          ? `${one.kind.replaceAll("-", " ")} ${one.target.replace(/^plan:/, "")}`
          : said(one),
      )
      .join("\n");
  if (typeof value === "object")
    return Object.values(value).map(said).filter(Boolean).join(" ");
  const text = typeof value === "string" ? value : JSON.stringify(value);
  return text.replace(/^plan:/, "");
}

/** The title a text gives its record, if it is of one. */
export const titleOf = (text: string | null): string => {
  const title = fieldsOf(text)?.title;
  return typeof title === "string" ? title : "";
};

export function differing(
  saved: string | null,
  files: string | null,
  before: string | null = null,
): Differing[] {
  const was = before === null ? null : fieldsOf(before);
  const ours = fieldsOf(saved),
    theirs = fieldsOf(files);
  if (!ours || !theirs || saved === null || files === null)
    return ours && theirs
      ? (["title", "detail"] as const).flatMap((field) => {
          const [a, b] = [said(ours[field]), said(theirs[field])];
          return a || b
            ? [
                {
                  label: labels[field]!,
                  saved: saved === null ? null : a,
                  files: files === null ? null : b,
                },
              ]
            : [];
        })
      : [{ label: "Text", saved, files }];
  const known: Differing[] = [];
  let others = 0;
  for (const field of new Set([
    ...Object.keys(labels),
    ...Object.keys(ours),
    ...Object.keys(theirs),
  ])) {
    if (JSON.stringify(ours[field]) === JSON.stringify(theirs[field])) continue;
    const label = labels[field];
    if (label)
      known.push({
        label,
        saved: said(ours[field]),
        files: said(theirs[field]),
        asBefore: was
          ? JSON.stringify(ours[field]) === JSON.stringify(was[field])
            ? "saved"
            : JSON.stringify(theirs[field]) === JSON.stringify(was[field])
              ? "files"
              : undefined
          : undefined,
        ...(was ? { before: said(was[field]) } : {}),
      });
    else others++;
  }
  // What only Pymtheg keeps of a record (which review a link had) has no words
  // of its own.
  if (others)
    known.push({
      label: "Also different",
      saved: "",
      files:
        others === 1
          ? "1 detail kept with it"
          : `${others} details kept with it`,
    });
  return known;
}

/** Which side changed what of a record, in a few words. */
export function changedWhere({
  saved,
  files,
  before,
}: {
  saved: string | null;
  files: string | null;
  before: string | null;
}): string {
  const fields = differing(saved, files, before).filter((one) => one.asBefore);
  const of = (side: "saved" | "files") =>
    fields
      .filter(({ asBefore }) => asBefore !== side)
      .map(({ label }) => label.toLowerCase())
      .join(", ");
  return `${of("saved")} changed here, ${of("files")} in the files`;
}

/** `text` around the part in which it is not `other`, at whole words. */
export function marked(
  text: string,
  other: string,
): [before: string, different: string, after: string] {
  const words = text.split(/(\s+)/),
    those = other.split(/(\s+)/);
  let start = 0;
  while (start < words.length && words[start] === those[start]) start++;
  let end = 0;
  while (
    end < words.length - start &&
    end < those.length - start &&
    words[words.length - 1 - end] === those[those.length - 1 - end]
  )
    end++;
  const at = (from: number, to: number) => words.slice(from, to).join("");
  return [
    at(0, start),
    at(start, words.length - end),
    at(words.length - end, words.length),
  ];
}
