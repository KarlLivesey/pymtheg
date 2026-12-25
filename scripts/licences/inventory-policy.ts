// SPDX-License-Identifier: MIT
// Licence policy: the allow-list, obligations, licence classification and
// SPDX expression satisfiability.

/** Licences a shipped third-party component may carry (SPDX ids). */
export const allowed = new Set([
  "MIT",
  "ISC",
  "BSD-2-Clause",
  "BSD-3-Clause",
  "Apache-2.0",
  "0BSD",
  "BlueOak-1.0.0",
  "CC0-1.0",
  "Unlicense",
  "Unicode-3.0",
  "OFL-1.1",
]);

/** One-line obligations, plain words, not legal advice. */
export const obligations: Record<string, string> = {
  MIT: "keep the copyright notice and licence text with copies",
  ISC: "keep the copyright notice and licence text with copies",
  "BSD-2-Clause":
    "keep the copyright notice, conditions and disclaimer with copies",
  "BSD-3-Clause":
    "keep the copyright notice, conditions and disclaimer; do not use the authors' names to endorse",
  "Apache-2.0":
    "keep the licence text and any NOTICE file; mark files you changed; includes a patent licence that ends for anyone who sues over patents in the work",
  "0BSD": "no conditions",
  "BlueOak-1.0.0": "give each recipient the licence text or a link to it",
  "CC0-1.0": "no conditions (public-domain dedication)",
  Unlicense: "no conditions (public-domain dedication)",
  "Unicode-3.0": "keep the copyright and permission notice with copies",
  "OFL-1.1":
    "keep the copyright notice and licence text with copies; do not sell the font by itself or use its reserved names for a changed one",
  "MPL-2.0":
    "file-level copyleft: changed MPL files must stay MPL and their source be available",
};

/**
 * Reviewed explanations for flagged components (shown, never used to hide a
 * problem): keyed by package name, applied to every version.
 */
const mcpLicence =
  "0382b0057770ca05e9c350a50aa3b1c1fea84da0bc81d723bf00b9aa841be58a";
/**
 * Each reviewed explanation names the licences outside the allow-list that it
 * accepts (`allows`) and pins the exact licence text it was written for
 * (`sha256` of the package's licence files, in order). A changed licence file,
 * or any other licence found in it, is not covered and blocks again.
 */
export const explanations: Record<
  string,
  { text: string; allows: string[]; sha256: string }
> = {
  "@modelcontextprotocol/server": {
    text: "LICENSE explains a licensing transition from MIT to Apache-2.0: code from authors who have not consented to relicensing stays MIT. The file carries both texts; treat the package as Apache-2.0 and MIT together. It also says the project's documentation (not specifications) is CC-BY-4.0; the npm package ships code, a README and the LICENSE",
    allows: ["CC-BY-4.0"],
    sha256: mcpLicence,
  },
  "@modelcontextprotocol/core": {
    text: "same LICENSE as @modelcontextprotocol/server: MIT-to-Apache-2.0 transition, both texts apply; documentation CC-BY-4.0",
    allows: ["CC-BY-4.0"],
    sha256: mcpLicence,
  },
};

/** Recognise a licence text by its distinctive wording. */
export function classify(text: string): string[] {
  const t = text.replace(/\s+/g, " ");
  const found: string[] = [];
  if (/Apache License,? Version 2\.0/i.test(t)) found.push("Apache-2.0");
  if (/Blue Oak Model License/i.test(t)) found.push("BlueOak-1.0.0");
  if (/Mozilla Public License,? (Version )?2\.0/i.test(t))
    found.push("MPL-2.0");
  if (/CC0 1\.0 Universal/i.test(t)) found.push("CC0-1.0");
  if (/SIL Open Font License,? Version 1\.1/i.test(t)) found.push("OFL-1.1");
  if (
    /This is free and unencumbered software released into the public domain/i.test(
      t,
    )
  )
    found.push("Unlicense");
  if (
    /Permission is hereby granted, free of charge, to any person obtaining (?!a copy of the Font Software)/i.test(
      t,
    )
  )
    found.push("MIT");
  if (
    /Permission to use, copy, modify, and\/?(or)? distribute this software for any purpose with or without fee is hereby granted/i.test(
      t,
    )
  )
    found.push(
      /provided that the above copyright notice and this permission notice appear in all copies/i.test(
        t,
      )
        ? "ISC"
        : "0BSD",
    );
  if (/Redistribution and use in source and binary forms/i.test(t))
    found.push(
      /Neither the name|names of (its|the|any) contributors|name of the copyright holder/i.test(
        t,
      )
        ? "BSD-3-Clause"
        : "BSD-2-Clause",
    );
  if (/CC-BY-4\.0|Creative Commons Attribution 4\.0/i.test(t))
    found.push("CC-BY-4.0");
  if (
    /\bW3C License\b|W3C\S* SOFTWARE (AND DOCUMENT )?NOTICE AND LICENSE/i.test(
      t,
    )
  )
    found.push("W3C");
  if (/UNICODE LICENSE V3/i.test(t)) found.push("Unicode-3.0");
  else if (/UNICODE,? INC\.? LICENSE AGREEMENT|Unicode License/i.test(t))
    found.push("Unicode");
  if (/GNU (LESSER|LIBRARY) GENERAL PUBLIC LICENSE/i.test(t))
    found.push("LGPL");
  else if (/GNU AFFERO GENERAL PUBLIC LICENSE/i.test(t)) found.push("AGPL");
  else if (/GNU GENERAL PUBLIC LICENSE/i.test(t)) found.push("GPL");
  return found;
}

/** SPDX ids mentioned in a declared expression. */
export function spdxIds(expression: string | null | undefined): string[] {
  return String(expression ?? "")
    .replace(/[()]/g, " ")
    .split(/\s+/)
    .filter((w) => w && !/^(AND|OR|WITH)$/i.test(w));
}
/** Whether an SPDX expression can be satisfied using only allowed ids. */
export function satisfiable(
  expression: string | null | undefined,
  ids: Set<string> = allowed,
): boolean {
  const tokens = String(expression ?? "")
    .replace(/\(/g, " ( ")
    .replace(/\)/g, " ) ")
    .split(/\s+/)
    .filter(Boolean);
  let i = 0;
  const primary = (): boolean => {
    if (tokens[i] === "(") {
      i++;
      const v = or();
      i++;
      return v;
    }
    const id = tokens[i++];
    if (tokens[i] === "WITH") i += 2;
    return ids.has(id!);
  };
  const and = (): boolean => {
    let v = primary();
    while (tokens[i] === "AND") {
      i++;
      v = primary() && v;
    }
    return v;
  };
  const or = (): boolean => {
    let v = and();
    while (tokens[i] === "OR") {
      i++;
      v = and() || v;
    }
    return v;
  };
  return tokens.length > 0 && or();
}
