// SPDX-License-Identifier: MIT
import { z } from "zod";
import { hash } from "../shared/identity.js";
import { sortedJson } from "../shared/order.js";
import type { ArchitectureEdge } from "./schema.js";
import {
  edgeTargetKind,
  addEntity,
  addTypeName,
  chooseDefinition,
  record,
  recordText,
  type ArchitectureBuild,
} from "./model-build.js";

export const catalogueSchema = z
  .object({
    functions: z
      .array(
        z
          .object({
            id: z.string(),
            name: z.string(),
            owner: z.string(),
            symbol: z.string().optional(),
            status: z.string().optional(),
            description: z.string().optional(),
            args: z.record(z.string(), z.unknown()).optional(),
            returns: z.unknown().optional(),
            edges: z.array(z.unknown()).optional(),
            calls: z.array(z.string()).optional(),
          })
          .passthrough(),
      )
      .max(100000),
    types: z.record(z.string(), z.unknown()),
  })
  .passthrough();

/**
 * The catalogue fields whose key order is content: a function's `args` are
 * its parameters in order (`build.parameters`). Any other object's key
 * order carries no meaning, so it is not content.
 */
export const orderedFunctionFields = ["args"] as const;

/** A function/type catalogue: its functions and types become entities. */
export function indexCatalogue(
  build: ArchitectureBuild,
  path: string,
  raw: unknown,
): void {
  const { visit, owners } = build;
  if (!record(raw) || !Array.isArray(raw.functions) || !record(raw.types))
    return;
  const parsed = catalogueSchema.safeParse(raw);
  if (!parsed.success) {
    build.warnings.push(
      `${path}: retained completely; unsupported catalogue schema was not indexed.`,
    );
    return;
  }
  build.catalogues.push({ path, value: parsed.data });
  parsed.data.functions.forEach((f, i) => {
    visit();
    const id = f.symbol ? "function:" + f.symbol : "function:" + f.id;
    owners.add(f.owner);
    const entity = addEntity(build, {
      id,
      key: f.id,
      name: f.name,
      kind: "function",
      owner: f.owner,
      status: f.status ?? "unspecified",
      summary: f.description ?? "",
      contentHash: hash(sortedJson(f, orderedFunctionFields)),
      searchText: recordText([f, Object.keys(f.args ?? {})], visit),
      document: path,
      pointer: ["functions", i],
      identity: f.symbol ? "declared" : "name-derived",
    });
    build.functionSources.set(JSON.stringify([path, i]), entity);
    build.parameters.set(entity, f.args ? Object.keys(f.args) : null);
    const named = build.functions.get(f.id);
    if (named) named.push(entity);
    else build.functions.set(f.id, [entity]);
  });
  for (const [name, t] of Object.entries(parsed.data.types)) {
    visit();
    const number =
      record(t) && Number.isSafeInteger(t.number) ? Number(t.number) : null;
    const owner =
      record(t) && typeof t.owner === "string" ? t.owner : "unassigned";
    owners.add(owner);
    const entity = addEntity(build, {
      id: number === null ? "type:" + name : "type:" + number,
      key: name,
      name,
      kind: "type",
      owner,
      status: "imported-contract",
      summary: record(t) && typeof t.rule === "string" ? t.rule : "",
      contentHash: hash(sortedJson(t)),
      searchText: recordText(t, visit),
      document: path,
      pointer: ["types", name],
      identity: number === null ? "name-derived" : "declared",
    });
    build.typeSources.set(JSON.stringify([path, name]), entity);
    for (const key of [
      name,
      ...(record(t) && typeof t.rustPath === "string" ? [t.rustPath] : []),
    ])
      addTypeName(build, key, entity);
  }
}

/** Routes, commands, reviews, profiles and release state named by catalogues. */
export function indexForeignEntities(build: ArchitectureBuild): void {
  const { foreignLinks } = build;
  for (const catalogue of build.catalogues) {
    const addForeign = (
      kind: "route" | "command" | "review" | "profile" | "release",
      key: string,
      value: unknown,
      pointer: (string | number)[],
    ) => {
      build.visit();
      const text = JSON.stringify(value),
        entity = addEntity(build, {
          id: kind + ":" + key,
          key,
          name: key,
          kind,
          owner: "architecture",
          status:
            record(value) && typeof value.status === "string"
              ? value.status
              : "imported-unverified",
          summary:
            record(value) && typeof value.authority === "string"
              ? value.authority
              : typeof value === "string"
                ? value
                : "Imported " + kind,
          // Key order is not content: two orders of one record are one.
          contentHash: hash(sortedJson(value)),
          document: catalogue.path,
          pointer,
          identity: "declared",
          searchText: text.toLowerCase(),
        });
      if (record(value)) {
        for (const [field, relation] of [
          ["callees", "calls"],
          ["targets", "concerns"],
        ] as const)
          if (Array.isArray(value[field]))
            for (const target of value[field])
              if (typeof target === "string")
                foreignLinks.push({
                  owner: entity,
                  target,
                  kind: relation,
                  // A route's callees are functions; a review's targets
                  // may be any named record.
                  ...(relation === "calls"
                    ? { needs: edgeTargetKind(relation) }
                    : {}),
                });
        if (typeof value.evaluator === "string")
          foreignLinks.push({
            owner: entity,
            target: value.evaluator,
            kind: "evaluated-by",
            needs: edgeTargetKind("evaluated-by"),
          });
      }
      if (kind === "command")
        foreignLinks.push({
          owner: entity,
          target: key,
          kind: "invokes",
          needs: edgeTargetKind("invokes"),
        });
    };
    for (const field of [
      "publicRoutes",
      "adminRoutes",
      "replicatedCommands",
      "profiles",
    ]) {
      const values = catalogue.value[field];
      if (record(values))
        for (const [key, value] of Object.entries(values))
          addForeign(
            field === "profiles"
              ? "profile"
              : field === "replicatedCommands"
                ? "command"
                : "route",
            field.endsWith("Routes") ? field + ":" + key : key,
            value,
            [field, key],
          );
    }
    const reviews = catalogue.value.reviewFindings;
    if (Array.isArray(reviews))
      reviews.forEach((value, i) =>
        addForeign(
          "review",
          record(value) && typeof value.id === "string"
            ? value.id
            : String(i + 1),
          value,
          ["reviewFindings", i],
        ),
      );
    if (catalogue.value.releaseState !== undefined)
      addForeign("release", "release-state", catalogue.value.releaseState, [
        "releaseState",
      ]);
  }
}

/** Call edges listed by catalogue functions, with their argument bindings. */
export function indexCallEdges(build: ArchitectureBuild): void {
  const { functions, parameters, warnings } = build;
  for (const catalogue of build.catalogues)
    catalogue.value.functions.forEach((f, i) => {
      const listed =
        f.edges ?? f.calls?.map((callee) => ({ callee, kind: "call" })) ?? [];
      listed.forEach((raw, j) => {
        build.visit();
        if (!record(raw) || typeof raw.callee !== "string") {
          warnings.push(
            `${f.id}: unrecognised edge retained in the original document.`,
          );
          return;
        }
        const target = chooseDefinition(
          build,
          functions.get(raw.callee),
          catalogue.path,
          raw.callee,
        );
        const bindings = record(raw.bindings) ? raw.bindings : null;
        const required = target ? parameters.get(target) : null;
        const binding: ArchitectureEdge["binding"] =
          !target || !required
            ? "unknown"
            : required.length === 0
              ? "not-applicable"
              : !bindings
                ? "missing"
                : required.every((name) => Object.hasOwn(bindings, name))
                  ? "recorded"
                  : "partial";
        build.edges.push({
          from: build.functionSources.get(JSON.stringify([catalogue.path, i]))!
            .id,
          to: target?.id ?? "unresolved:" + raw.callee,
          targetName: raw.callee,
          kind: typeof raw.kind === "string" ? raw.kind : "call",
          order:
            typeof raw.order === "number" && Number.isFinite(raw.order)
              ? raw.order
              : j + 1,
          document: catalogue.path,
          pointer: f.edges
            ? ["functions", i, "edges", j]
            : ["functions", i, "calls", j],
          binding,
          unresolved: !target,
        });
      });
    });
}
