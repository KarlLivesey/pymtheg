// SPDX-License-Identifier: MIT
// Scaffold and contract output for the selected run: the chosen language,
// purpose and body mode, previews, downloads and baseline comparison.
import type React from "react";
import { useState } from "react";
import {
  compareContractManifests,
  contractManifestSchema,
} from "../../src/contracts/manifest";
import {
  defaultScaffoldBodyMode,
  type OutputMode,
  type ScaffoldBodyMode,
} from "../../src/shared/outputs";
import { decodeUtf8 } from "../../src/shared/text";
import type { StudioRun } from "../../src/studio/protocol";
import { api } from "./api";
import { object } from "./app-helpers";
import { useChanged } from "./useChanged";

export type Scaffold = ReturnType<typeof useScaffold>;

export function useScaffold(
  current: StudioRun | null,
  setError: (message: string) => void,
  setNotice: (message: string) => void,
) {
  const [scaffoldPreview, setScaffoldPreview] = useState<{
    runId: string;
    target: string;
    body: ScaffoldBodyMode;
    mode: OutputMode;
    source: string;
    omitted: number;
  } | null>(null);
  const [scaffoldMode, setScaffoldMode] = useState<OutputMode>("stubs");
  const [scaffoldDrift, setScaffoldDrift] = useState<ReturnType<
    typeof compareContractManifests
  > | null>(null);
  const [scaffoldTarget, setScaffoldTarget] = useState("typescript");
  const [scaffoldBody, setScaffoldBody] = useState<ScaffoldBodyMode>(
    defaultScaffoldBodyMode,
  );
  if (useChanged([current?.id, scaffoldTarget, scaffoldMode]))
    setScaffoldDrift(null);
  async function exportScaffold(previewOnly = false, manifestOnly = false) {
    try {
      if (!current) return;
      const raw = await api("scaffold", {
        id: current.id,
        target: scaffoldTarget,
        body: scaffoldBody,
        mode: scaffoldMode,
      });
      if (
        !object(raw) ||
        typeof raw.source !== "string" ||
        typeof raw.extension !== "string" ||
        !Array.isArray(raw.omitted)
      )
        throw Error("Invalid scaffold response");
      if (previewOnly) {
        setScaffoldPreview({
          runId: current.id,
          target: scaffoldTarget,
          body: scaffoldBody,
          mode: scaffoldMode,
          source: raw.source,
          omitted: raw.omitted.length,
        });
        return;
      }
      if (
        manifestOnly &&
        (raw.omitted.length > 0 ||
          current.report?.diagnostics.some((d) => d.severity === "error"))
      )
        throw Error(
          "Baseline not saved: repair the unresolved contracts or source errors before saving a comparison baseline.",
        );
      const blob = new Blob(
          [
            manifestOnly
              ? JSON.stringify(
                  contractManifestSchema.parse(raw.contractManifest),
                  null,
                  2,
                )
              : raw.source,
          ],
          { type: "text/plain" },
        ),
        url = URL.createObjectURL(blob),
        link = document.createElement("a");
      link.href = url;
      link.download = manifestOnly
        ? "contracts.manifest.json"
        : "contracts" + raw.extension;
      link.click();
      URL.revokeObjectURL(url);
      setNotice(
        `Downloaded ${manifestOnly ? "contract comparison baseline" : scaffoldMode === "contracts" ? "regenerable contracts without implementation bodies" : scaffoldTarget + " scaffold with " + (scaffoldBody === "fail-fast" ? "fail-fast stubs" : "empty bodies")}. ${raw.omitted.length} unresolved or unsupported declarations omitted. Returns, effects and cleanup still need implementation.`,
      );
    } catch (e) {
      setError(String(e));
    }
  }
  async function compareScaffold(event: React.ChangeEvent<HTMLInputElement>) {
    const file = event.target.files?.[0];
    if (!file || !current) return;
    setScaffoldDrift(null);
    try {
      if (file.size > 16 * 1024 * 1024)
        throw Error("Contract manifest exceeds 16 MiB");
      const previous = JSON.parse(
        decodeUtf8(await file.arrayBuffer(), file.name),
      ) as unknown;
      const raw = await api("scaffold", {
        id: current.id,
        target: scaffoldTarget,
        body: scaffoldBody,
        mode: scaffoldMode,
      });
      if (!object(raw)) throw Error("Invalid scaffold response");
      setScaffoldDrift(
        compareContractManifests(
          previous,
          contractManifestSchema.parse(raw.contractManifest),
        ),
      );
    } catch (error) {
      setError(String(error));
    }
    event.target.value = "";
  }
  return {
    run: current,
    scaffoldPreview,
    scaffoldMode,
    setScaffoldMode,
    scaffoldDrift,
    setScaffoldDrift,
    scaffoldTarget,
    setScaffoldTarget,
    scaffoldBody,
    setScaffoldBody,
    exportScaffold,
    compareScaffold,
  };
}
