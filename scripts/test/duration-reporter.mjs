// SPDX-License-Identifier: MIT
// Node test reporter that writes one JSON line per finished test or suite:
// file, name, nesting depth, duration in milliseconds and outcome. Events
// for one file arrive in completion order (children before their parent),
// which durations.mjs uses to rebuild full names.
//
//   node --test --test-reporter=spec --test-reporter-destination=stdout \
//     --test-reporter=./scripts/test/duration-reporter.mjs \
//     --test-reporter-destination=durations.ndjson test/*.test.mjs
export default async function* durationReporter(source) {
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
