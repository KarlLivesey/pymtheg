// SPDX-License-Identifier: MIT
// Node test reporter that writes one JSON line per finished test or suite:
// file, name, nesting depth, duration in milliseconds and outcome. Events
// for one file arrive in completion order (children before their parent),
// which durations.ts uses to rebuild full names.
//
//   node scripts/test/run.ts --full --test-reporter=spec --test-reporter-destination=stdout \
//     --test-reporter=./scripts/test/duration-reporter.ts \
//     --test-reporter-destination=durations.ndjson
import type { TestEvent } from "node:test/reporters";

export default async function* durationReporter(
  source: AsyncIterable<TestEvent>,
) {
  for await (const event of source) {
    if (event.type !== "test:pass" && event.type !== "test:fail") continue;
    const { data } = event;
    yield `${JSON.stringify({
      file: data.file ?? null,
      name: data.name,
      nesting: data.nesting,
      ms: data.details?.duration_ms ?? 0,
      kind: data.details?.type ?? "test",
      status: event.type === "test:pass" ? "pass" : "fail",
      skip: Boolean(data.skip),
      todo: Boolean(data.todo),
    })}\n`;
  }
}
