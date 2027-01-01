// SPDX-License-Identifier: MIT
import type { AnalysisResult, Report } from "./report.js";
import type { Finding } from "../shared/finding.js";
import type { Span } from "../shared/identity.js";
import { isSpan, object } from "../shared/guards.js";

type Files = Report["snapshot"]["files"];
const mount = "//snapshot/";
const absolute = /^(?:[A-Za-z]:[\\/]|[\\/])/;

// An imported run may come from another OS or have unsorted files.
export function relativeFiles(files: Files) {
  const first = files[0]?.file;
  if (!first) return;
  const separator =
    first.startsWith("\\\\") || /^[A-Za-z]:\\/.test(first) ? "\\" : "/";
  let end = first.length;
  for (const { file } of files) {
    let i = 0;
    while (i < end && first[i] === file[i]) i++;
    end = i;
  }
  const common = first.slice(0, end);
  const directory = common.startsWith(mount)
    ? mount.length
    : absolute.test(first)
      ? common.lastIndexOf(separator) + 1
      : 0;
  if (absolute.test(first) && !directory) return;
  const prefix = first.slice(0, directory);
  if (/^(?:\/|[A-Za-z]:[\\/])$/.test(prefix) && files.length > 1) return;
  if (prefix.startsWith("\\\\") && prefix.split("\\").length < 5) return;
  const names = new Map<string, string>();
  const used = new Set<string>();
  for (const { file } of files) {
    const name = file.slice(directory).replaceAll(separator, "/");
    if (!relativeName(name) || used.has(name)) return;
    used.add(name);
    names.set(file, name);
  }
  return { prefix, names, mounted: prefix === mount };
}

function relativeName(name: string) {
  return (
    !/^[A-Za-z]:|\\/.test(name) &&
    name.split("/").every((part) => part && part !== "." && part !== "..")
  );
}

// Studio navigates absolute snapshot paths. Keep portable imports in their
// own namespace, separate from the recipient's working directory.
export function importedFiles(files: Files) {
  const names = new Map<string, string>();
  for (const { file } of files) {
    if (!relativeName(file) || names.has(file))
      throw Error("Expected unique relative paths in the report.");
    names.set(file, mount + file);
  }
  return names;
}

export function mapReportPaths(
  report: Report,
  names: Map<string, string>,
): Report {
  function reference(value: string) {
    const exact = names.get(value);
    if (exact) return exact;
    const split = value.lastIndexOf("#");
    const file = split < 0 ? undefined : names.get(value.slice(0, split));
    if (file) return file + value.slice(split);
    if (absolute.test(value))
      throw Error(
        "A location outside the snapshot cannot be made relative. Review the report before keeping original paths.",
      );
    return value;
  }
  // A generated assumption can describe a declaration before giving its
  // file#symbol ID. Try the longest matching file first, including spaces.
  const lengths = new Set<number>();
  for (const file of names.keys()) lengths.add(file.length);
  const longestFirst = [...lengths].sort((a, b) => b - a);
  function assumption(value: string) {
    const split = value.lastIndexOf("#");
    if (split < 0) return value;
    for (const length of longestFirst) {
      const start = split - length;
      if (start < 0 || (start > 0 && value[start - 1] !== " ")) continue;
      const file = names.get(value.slice(start, split));
      if (file) return value.slice(0, start) + file + value.slice(split);
    }
    return value;
  }
  const span = (value: Span) => ({ ...value, file: reference(value.file) });
  const finding = (value: Finding) => ({
    ...value,
    span: span(value.span),
    related: value.related.map(span),
    path: value.path.map(reference),
  });

  // Only translate recorded locations. Arguments, trace states and other
  // model values can contain arbitrary records and strings.
  function witness({
    analysisKind,
    witnessOrDerivation: value,
  }: AnalysisResult) {
    if (!object(value)) return value;
    const result = { ...value };
    if (analysisKind === "rule-copies" && Array.isArray(value.definitions))
      result.definitions = value.definitions.map((id: unknown) =>
        typeof id === "string" ? reference(id) : id,
      );
    const locations = (key: string, fields: string[]) => {
      const rows = value[key];
      if (!Array.isArray(rows)) return;
      result[key] = rows.map((row: unknown) => {
        if (!object(row)) return row;
        const item = { ...row };
        if (key === "examples") {
          if (typeof item.entry === "string")
            item.entry = reference(item.entry);
          if (Array.isArray(item.assumptions))
            item.assumptions = item.assumptions.map((text: unknown) =>
              typeof text === "string" ? assumption(text) : text,
            );
        }
        if (analysisKind === "cost" && typeof item.of === "string")
          item.of = reference(item.of);
        for (const field of fields) {
          const location = item[field];
          if (isSpan(location)) item[field] = span(location);
        }
        return item;
      });
    };
    if (analysisKind === "behaviour") {
      locations("events", ["span"]);
      locations("eventCoverage", ["span"]);
      locations("sampledEvents", ["span"]);
      locations("domainViolations", ["span", "declarationSpan"]);
    }
    if (
      typeof value.kind === "string" &&
      /^source-.*-counterexamples$/.test(value.kind)
    )
      locations("examples", ["call", "condition"]);
    if (analysisKind === "cost") {
      locations("parts", ["span"]);
      locations("counted", []);
    }
    if (value.kind === "candidate-call-arguments")
      locations("candidates", ["precondition"]);
    return result;
  }
  /** What is said of a declaration: its ID and its place. */
  const placed = <T extends { of?: string; span?: Span }>(one: T): T => ({
    ...one,
    ...(one.of !== undefined && { of: reference(one.of) }),
    ...(one.span && { span: span(one.span) }),
  });
  const analysis = (value: AnalysisResult) => ({
    ...value,
    propertyId: reference(value.propertyId),
    assumptions: value.assumptions.map(assumption),
    ...(value.takes && { takes: value.takes.map(placed) }),
    ...(value.open && { open: value.open.map(placed) }),
    diagnostics: value.diagnostics.map(finding),
    witnessOrDerivation: witness(value),
  });
  const { snapshot, session, consumers } = report;
  return {
    ...report,
    snapshot: {
      ...snapshot,
      files: snapshot.files.map((file) => ({
        ...file,
        file: reference(file.file),
      })),
    },
    session: {
      ...session,
      ...(session.entry ? { entry: reference(session.entry) } : {}),
      staleFiles: session.staleFiles.map(reference),
    },
    diagnostics: report.diagnostics.map(finding),
    results: report.results.map(analysis),
    dependencies: report.dependencies.map((edge) => ({
      ...edge,
      from: reference(edge.from),
      to: reference(edge.to),
    })),
    ...(consumers
      ? {
          consumers: {
            ...consumers,
            selectedFiles: consumers.selectedFiles.map(reference),
            ...(consumers.incompleteFiles
              ? { incompleteFiles: consumers.incompleteFiles.map(reference) }
              : {}),
            symbolIds: consumers.symbolIds.map(reference),
            diagnostics: consumers.diagnostics.map(finding),
            results: consumers.results.map(analysis),
          },
        }
      : {}),
    artifacts: [],
  };
}

// Imported files may carry additional metadata allowed by the report schema.
export function fileWithoutText(file: Files[number]) {
  return { ...file, text: "" };
}

// Studio omits text before copying each batch to its export worker.
// Recheck at serialization without rebuilding an already stripped snapshot.
export function withoutSourceText(report: Report): Report {
  const { snapshot } = report;
  if (snapshot.files.every((file) => file.text === "")) return report;
  return {
    ...report,
    snapshot: {
      ...snapshot,
      files: snapshot.files.map(fileWithoutText),
    },
  };
}

// The CLI and Studio share the same export envelope. Only the explicit
// archival choices in Studio can retain original paths or source text.
export function reportExportJson(
  report: Report,
  includeSource: boolean,
  paths: ReturnType<typeof relativeFiles>,
  // Native witnesses can contain bigints. A report read from JSON already
  // has decimal strings, so it needs no per-value conversion on export.
  values: "native" | "json" = "native",
) {
  const exported = includeSource ? report : withoutSourceText(report);
  const json = JSON.stringify(
    {
      format: "pymtheg.export/v1",
      containsSource: includeSource,
      ...(paths ? { sourcePaths: "relative" } : {}),
      report: paths ? mapReportPaths(exported, paths.names) : exported,
    },
    values === "json"
      ? undefined
      : (_, value: unknown) =>
          typeof value === "bigint" ? value.toString() : value,
  );
  // Diagnostics and open-ended witness data can mention a local directory.
  // Refuse the export instead of silently altering that evidence.
  if (
    paths &&
    paths.prefix.length > 1 &&
    json.includes(JSON.stringify(paths.prefix).slice(1, -1))
  )
    throw Error(
      "The source directory still appears in the report. Review the evidence before exporting with original paths.",
    );
  return json;
}
