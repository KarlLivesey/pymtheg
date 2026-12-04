// SPDX-License-Identifier: MIT
import { deserialize, serialize } from "node:v8";
import type { ParseResult } from "../../types.js";

type FileResult = [path: string, result: ParseResult];
type PackedResult = [path: string, result: Buffer];
type Transform = (path: string, result: ParseResult) => ParseResult;

/**
 * A differential compiler pass reads each provisional result once. Keep
 * the rest in buffers while that program is live, then restore the drafts
 * after its last extraction. Each phase keeps the original file order.
 */
export function mapCompilerResults(
  results: FileResult[],
  open: () => Transform,
): void {
  const packed = new Array<PackedResult>(results.length);
  for (let index = packed.length - 1; index >= 0; index--) {
    const [path, result] = results.pop()!;
    packed[index] = [path, serialize(result)];
  }
  transformPacked(packed, open());
  for (let index = packed.length - 1; index >= 0; index--) {
    const [path, result] = packed.pop()!;
    results[index] = [path, deserialize(result) as ParseResult];
  }
}

/** Keep the transform and its compiler program out of the restoring phase. */
function transformPacked(packed: PackedResult[], transform: Transform): void {
  for (const [index, [path, buffer]] of packed.entries()) {
    const result = deserialize(buffer) as ParseResult;
    const after = transform(path, result);
    if (after !== result) packed[index] = [path, serialize(after)];
  }
}
