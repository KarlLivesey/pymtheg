// SPDX-License-Identifier: MIT
import { mkdirSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
/**
 * Where a browser test writes an artifact (screenshot, measurement):
 * PYM_BROWSER_EVIDENCE_DIR, or a temporary folder. Fixtures and application
 * paths are unchanged.
 */
export function browserEvidence(path: string): string {
  const root =
    process.env.PYM_BROWSER_EVIDENCE_DIR ??
    join(tmpdir(), "pymtheg-browser-artifacts");
  const target = join(root, path);
  mkdirSync(dirname(target), { recursive: true });
  return target;
}
