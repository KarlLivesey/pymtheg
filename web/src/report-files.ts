// SPDX-License-Identifier: MIT
// Read an exported report back as a frozen, imported run.
import { decodeUtf8 } from "../../src/shared/text";
import type { StudioRun } from "../../src/studio/protocol";
import schema from "../../docs/report.schema.json";
import validateReport from "./generated/report.js";
import { knownFields } from "../../src/reporting/known-fields";
import {
  importedFiles,
  mapReportPaths,
} from "../../src/reporting/report-paths";
import { object, relativePath, studioKind } from "./app-helpers";
import { recordedSeed } from "../../src/reporting/search-comparison";
import { importedChecks } from "./report-checks";

export const reportImportLimit = 8 * 1024 * 1024;

const sessionStatus = {
  Completed: "completed",
  Cancelled: "cancelled",
  Failed: "failed",
} as const;

export type ImportResult = { run: StudioRun } | { error: string };

export function importReport(
  bytes: ArrayBuffer,
  root: string | undefined,
  progress?: (stage: string) => void,
): ImportResult {
  try {
    return { run: parseReportUpload(bytes, root, progress) };
  } catch (error) {
    return {
      error: error instanceof Error ? error.message : "Try a different report.",
    };
  }
}

function parseReportUpload(
  bytes: ArrayBuffer,
  root: string | undefined,
  progress?: (stage: string) => void,
): StudioRun {
  progress?.("Parsing");
  const text = decodeUtf8(bytes, "The file").replace(/^\uFEFF/, "");
  let raw: unknown;
  try {
    raw = JSON.parse(text);
  } catch {
    // A parser error can quote the contents of a file picked by mistake.
    throw Error(
      (text.trim() ? "Invalid JSON." : "The file is empty.") +
        " Choose a JSON report exported by Studio or the CLI.",
    );
  }
  const envelope =
    object(raw) && raw.format === "pymtheg.export/v1" ? raw : null;
  progress?.("Validating");
  const { value: report, passedOver } = knownFields(
    envelope ? envelope.report : raw,
    schema,
  );
  // What a file says it is: anything else can be any JSON, picked by mistake.
  const version =
    object(report) && typeof report.schemaVersion === "string"
      ? /^pymtheg\.report\/v(\d+)$/.exec(report.schemaVersion)?.[1]
      : undefined;
  if (version === undefined)
    throw Error(
      "This is not a Pymtheg check report. Choose a JSON report exported by Studio or the CLI.",
    );
  if (!validateReport(report)) {
    const error = validateReport.errors?.[0];
    // Only name fields from the schema. An instance path or extra property
    // can contain arbitrary text from a file chosen by mistake.
    const field = error?.schemaPath.match(/\/properties\/([^/]+)\/[^/]+$/)?.[1];
    let detail = "";
    if (error?.keyword === "required")
      detail = ` Missing required field “${error.params.missingProperty}”.`;
    else if (field) detail = ` Check the “${field}” field.`;
    throw Error(
      passedOver > 0 || Number(version) > 1
        ? `A later Pymtheg wrote this report, and this version cannot read it.${detail} Update Pymtheg, or open the report with the version that wrote it.`
        : "This report does not match the Pymtheg evidence schema." +
            detail +
            " Export the report again from Studio or the CLI, or update Pymtheg if a later version wrote it.",
    );
  }
  progress?.("Preparing");
  let imported = report;
  if (envelope?.sourcePaths === "relative") {
    const names = importedFiles(report.snapshot.files);
    try {
      imported = mapReportPaths(report, names);
    } catch {
      throw Error(
        "A portable report location could not be matched to the snapshot. Export the report again and retry.",
      );
    }
  }
  const r: StudioRun = {
    sequence: 1,
    id: crypto.randomUUID(),
    request: {
      clientId: "imported",
      revision: -1,
      file: relativePath(root, imported.snapshot.files[0]?.file ?? ""),
      buffers: {},
      // The synthetic request is never executed. Labels use the report.
      kind: studioKind(imported.session.requested) ?? "check",
      ...importedChecks(imported),
      entry: "",
      seed: recordedSeed(imported) ?? "",
      maxSteps: 1,
      maxSamples: 1,
    },
    status: sessionStatus[imported.session.state],
    phase: "finished",
    report: imported,
    symbols: [],
    error: null,
    ...(passedOver > 0 && { passedOver }),
  };
  return r;
}
