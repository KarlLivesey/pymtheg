// SPDX-License-Identifier: MIT
// Summarising one repository's index result.

import { compare, languageExtensions } from "./run-env.mjs";

export function reasonFamily(reason) {
  return reason
    .replace(/\b[Ss]yntax error at line \d+, column \d+: /, "Syntax error: ")
    .replace(/\bsyntax error in lines? \d+(?:–\d+)?: /, "Syntax error: ")
    .replace(/^line \d+, column \d+: /, "Syntax error: ")
    .replace(/^\d+:\d+: /, "")
    .replace(/ Found: ".*"\.$/, "");
}

// Each stored resolution class separately. A 0.1.0 CLI reports no library
// count (schema 3 has none); a library link is never resolved in the checkout.
// Only CLIs before graph schema 5 report candidate sets (`ambiguous`).
export function linkShares({ links, ambiguous, unresolved, library }) {
  const outside = library ?? 0;
  const resolved = links - (ambiguous ?? 0) - unresolved - outside;
  if (![links, resolved, ambiguous ?? 0, unresolved, outside].every((value) => Number.isSafeInteger(value) && value >= 0))
    throw Error("Invalid released graph link counts");
  const classes = { resolved, ...(ambiguous === undefined ? {} : { ambiguous }), unresolved, ...(library === undefined ? {} : { library }) };
  return {
    total: links,
    ...classes,
    percentages: links ? Object.fromEntries(Object.entries(classes)
      .map(([key, count]) => [key, Math.round(10_000 * count / links) / 100])) : null,
  };
}

export function lineForOffset(source, offset) {
  return source.slice(0, offset).split("\n").length;
}

export function selectSearchSample(matches, language) {
  return matches?.find(({ file, id }) =>
    languageExtensions[language].test(file) && /^symbol:[a-f0-9]{64}$/.test(id));
}

export async function summarizeIndex(report, locate, redact = (value) => value) {
  const groups = new Map();
  for (const entry of report.failedFiles) {
    const message = redact(entry.reason);
    const reason = reasonFamily(message);
    const key = JSON.stringify([entry.language, reason]);
    if (!groups.has(key)) groups.set(key, { language: entry.language, reason, count: 0, files: [], examples: [] });
    const group = groups.get(key);
    group.count++;
    group.files.push(entry.path);
    if (group.examples.length < 2) {
      group.examples.push({ file: entry.path, line: await locate(entry), message: message.slice(0, 260) });
    }
  }
  const { report: details, complete } = report.sync;
  const errors = Object.fromEntries(["errors", "analysisErrors", "resolutionErrors"].map((key) => {
    const entries = details[key];
    return [key, { count: entries.length, examples: entries.slice(0, 2).map((entry) => ({
      ...(entry.path ? { file: entry.path } : { module: entry.module }),
      message: redact(entry.message).slice(0, 260),
    })) }];
  }));
  return {
    complete,
    fileCounts: Object.fromEntries(report.modules.map(({ id, files }) => [id, files])),
    symbolCount: report.counts.symbols,
    partialFileCount: report.counts.partial,
    failedFileCount: report.failedFiles.length,
    failures: [...groups.values()].sort((a, b) => b.count - a.count || compare(a.reason, b.reason) || compare(a.language ?? "", b.language ?? "")),
    links: linkShares(report.counts),
    ...(Object.values(errors).some(({ count }) => count > 0) ? { errors } : {}),
  };
}
