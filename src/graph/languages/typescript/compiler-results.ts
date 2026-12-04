// SPDX-License-Identifier: MIT
import { deserialize, serialize } from "node:v8";
import type { ParseResult } from "../../types.js";

type FileResult = [path: string, result: ParseResult];
type PackedResult = [path: string, result: Buffer];

/** Provisional results kept outside the V8 heap while a program is live. */
export class CompilerResults {
  private packed: PackedResult[] = [];

  add(path: string, result: ParseResult): void {
    this.packed.push([path, serialize(result)]);
  }

  clear(): void {
    this.packed.length = 0;
  }

  *entries(): Generator<FileResult, void, undefined> {
    for (const [path, buffer] of this.packed)
      yield [path, deserialize(buffer) as ParseResult];
  }

  *drain(): Generator<FileResult, void, undefined> {
    const remaining = this.packed.reverse();
    this.packed = [];
    while (remaining.length) {
      const [path, buffer] = remaining.pop()!;
      yield [path, deserialize(buffer) as ParseResult];
    }
  }

  rewrite(transform: (path: string, result: ParseResult) => ParseResult): void {
    for (const [index, [path, buffer]] of this.packed.entries()) {
      const result = deserialize(buffer) as ParseResult;
      const after = transform(path, result);
      if (after !== result) this.packed[index] = [path, serialize(after)];
    }
  }
}
