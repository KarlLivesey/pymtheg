// SPDX-License-Identifier: MIT
// Inheritance origins: the captured or imported base class each class family
// extends, marked uncertain when the class itself is rewritten or escapes.
import ts from "typescript";
import { type ObservedGraph } from "./schema.js";
import { importedTarget } from "./typescript-import-targets.js";
import {
  beginFile,
  budgetDiagnostic,
  checkBudget,
  rethrowUnlessBudget,
  type TsObservation,
} from "./typescript-observation.js";
import { symbolAt } from "./typescript-syntax.js";

type InheritanceOrigins = NonNullable<ObservedGraph["inheritanceOrigins"]>;

function baseCandidates(
  obs: TsObservation,
  classIds: Set<string>,
  base: ts.Expression,
) {
  const candidates = new Set<string>();
  const collect = (type: ts.Type) => {
    checkBudget(obs);
    if (type.isUnionOrIntersection()) {
      for (const t of type.types) collect(t);
      return;
    }
    for (const d of type.getSymbol()?.declarations ?? []) {
      const id = obs.nodeIds.get(d);
      if (id && classIds.has(id)) candidates.add(id);
    }
  };
  collect(obs.checker.getTypeAtLocation(base));
  for (const d of symbolAt(obs, base)?.declarations ?? []) {
    const id = obs.nodeIds.get(d);
    if (id && classIds.has(id)) candidates.add(id);
  }
  return candidates;
}

function familyOrigins(
  obs: TsObservation,
  classIds: Set<string>,
  family: TsObservation["inheritanceFamilies"][number],
  origins: InheritanceOrigins,
) {
  const file = family.owner.getSourceFile();
  checkBudget(obs);
  const symbol =
    symbolAt(obs, family.owner.name ?? family.owner) ??
    obs.checker.getTypeAtLocation(family.owner).getSymbol();
  const binding =
    ts.isClassExpression(family.owner) &&
    ts.isVariableDeclaration(family.owner.parent)
      ? symbolAt(obs, family.owner.parent.name)
      : undefined;
  const uncertain = !!(
    (symbol && (obs.mutated.has(symbol) || obs.escaped.has(symbol))) ||
    (binding && (obs.mutated.has(binding) || obs.escaped.has(binding)))
  );
  const identity = obs.nodeIds.get(family.owner);
  const owner =
    identity && (classIds.has(identity) || obs.bindingIds.has(identity))
      ? identity
      : obs.nodeIds.get(file)!;
  if (!obs.retainedIds.has(owner)) return;
  for (const base of family.bases) {
    checkBudget(obs);
    const candidates = baseCandidates(obs, classIds, base);
    const imported = importedTarget(obs, base, true);
    for (const id of candidates)
      origins.push({
        owner,
        base: id,
        ...(uncertain ? { uncertain: true as const } : {}),
      });
    if (imported && !candidates.size)
      origins.push({
        owner,
        base: null,
        importTarget: { file: imported.file, name: imported.name },
        ...(uncertain ? { uncertain: true as const } : {}),
      });
  }
}

export function inheritanceOrigins(obs: TsObservation): InheritanceOrigins {
  const origins: InheritanceOrigins = [];
  const classIds = new Set(
    obs.nodes.filter((n) => n.kind === "class").map((n) => n.id),
  );
  let inheritanceFile: ts.SourceFile | undefined;
  for (const family of obs.inheritanceFamilies) {
    const file = family.owner.getSourceFile();
    if (obs.declarationFailures.has(file.fileName)) continue;
    if (inheritanceFile !== file) {
      beginFile(obs, file);
      inheritanceFile = file;
    }
    try {
      familyOrigins(obs, classIds, family, origins);
    } catch (error) {
      rethrowUnlessBudget(obs, error);
      obs.relationshipFailures.add(file.fileName);
      obs.originsComplete = false;
      budgetDiagnostic(obs, file, "inheritance origins");
    }
  }
  return origins;
}
