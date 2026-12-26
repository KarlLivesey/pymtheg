// SPDX-License-Identifier: MIT
// The type catalogue offered by the new-design form: the record and choice
// types of the latest checked design, reloaded when that check changes.
import { useEffect, useState } from "react";
import type { InterfaceContext } from "../../src/editing/interface-builder";
import type { StudioRun } from "../../src/studio/protocol";
import { api } from "./api";
import { absolutePath, object, relativePath } from "./app-helpers";
import { useChanged } from "./useChanged";

export function useTypeCatalogue(
  newFile: boolean,
  current: StudioRun | null,
  file: string,
  root: string | undefined,
) {
  const [projectTypes, setProjectTypes] = useState<InterfaceContext["types"]>(
      [],
    ),
    [typeCatalogue, setTypeCatalogue] = useState<{
      status: "idle" | "loading" | "ready" | "error";
      message: string;
    }>({ status: "idle", message: "" });
  // The new-design type catalogue follows the latest checked design.
  const catalogueRun = current?.report ? current.id : undefined;
  if (
    useChanged([newFile, current?.id, current?.report?.snapshot.id, file, root])
  ) {
    setProjectTypes([]);
    setTypeCatalogue(
      !newFile
        ? { status: "idle", message: "" }
        : !file
          ? { status: "ready", message: "" }
          : !catalogueRun
            ? {
                status: "loading",
                message: "Checking the current source for available types…",
              }
            : {
                status: "loading",
                message: "Loading types from the checked design…",
              },
    );
  }
  useEffect(() => {
    if (!newFile || !file || !catalogueRun) return;
    let active = true;
    void api("interface", {
      action: "types",
      runId: catalogueRun,
      file: absolutePath(root, file),
    })
      .then((raw) => {
        if (!object(raw) || !Array.isArray(raw.types))
          throw Error("Invalid checked type catalogue");
        const types: InterfaceContext["types"] = [];
        for (const value of raw.types) {
          if (
            !object(value) ||
            typeof value.name !== "string" ||
            typeof value.symbolId !== "string" ||
            typeof value.file !== "string"
          )
            throw Error("Invalid checked type");
          if (value.kind !== "record" && value.kind !== "choice") continue;
          types.push({
            name: value.name,
            symbolId: value.symbolId,
            file: relativePath(root, value.file),
            kind: value.kind,
          });
        }
        if (active) {
          setProjectTypes(types);
          setTypeCatalogue({ status: "ready", message: "" });
        }
      })
      .catch((e) => {
        if (active) setTypeCatalogue({ status: "error", message: String(e) });
      });
    return () => {
      active = false;
    };
  }, [newFile, catalogueRun, current?.report?.snapshot.id, file, root]);
  return { projectTypes, typeCatalogue };
}
