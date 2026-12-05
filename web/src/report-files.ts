// SPDX-License-Identifier: MIT
// Evidence report files: export the selected run's report and read an
// exported report back as a frozen, imported run.
import type { Report } from "../../src/reporting/report";
import { decodeUtf8 } from "../../src/shared/text";
import type { StudioRun } from "../../src/studio/protocol";
import { report as readReport } from "./api";
import { object } from "./app-helpers";

export function exportReport(
  report: Report | null,
  includeSource: boolean,
  kind: string | undefined,
) {
  if (!report) return;
  const copy = structuredClone(report);
  if (!includeSource)
    copy.snapshot.files = copy.snapshot.files.map((f) => ({
      ...f,
      text: "",
    }));
  const blob = new Blob(
      [
        JSON.stringify(
          {
            format: "pymtheg.export/v1",
            containsSource: includeSource,
            report: copy,
          },
          null,
          2,
        ),
      ],
      { type: "application/json" },
    ),
    url = URL.createObjectURL(blob),
    link = document.createElement("a");
  link.href = url;
  link.download = `pymtheg-${kind ?? "report"}-${report.snapshot.id.slice(0, 8)}.json`;
  link.click();
  URL.revokeObjectURL(url);
}
export async function readReportUpload(
  upload: File,
  relative: (name: string) => string,
): Promise<StudioRun> {
  if (upload.size > 8 * 1024 * 1024) throw Error("Report exceeds 8 MiB.");
  const raw: unknown = JSON.parse(
    decodeUtf8(await upload.arrayBuffer(), upload.name).replace(/^\uFEFF/, ""),
  );
  const imported = readReport(
    object(raw) && raw.format === "pymtheg.export/v1" ? raw.report : raw,
  );
  const r: StudioRun = {
    sequence: 1,
    id: crypto.randomUUID(),
    request: {
      clientId: "imported",
      revision: -1,
      file: relative(imported.snapshot.files[0]?.file ?? ""),
      buffers: {},
      kind: "check",
      entry: "",
      seed: "",
      maxSteps: 1,
      maxSamples: 1,
    },
    status: "completed",
    phase: "finished",
    report: imported,
    symbols: [],
    error: null,
  };
  return r;
}
