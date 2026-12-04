// SPDX-License-Identifier: MIT
import assert from "node:assert/strict";
import { test } from "node:test";
import { joinScip } from "../dist/graph/languages/rust/toolchain-join.js";

test("verified standard impl bodies can offer answers at exact call tokens", () => {
  const core =
    "rust-analyzer cargo core https://github.com/rust-lang/rust/library/core ";
  const alloc =
    "rust-analyzer cargo alloc https://github.com/rust-lang/rust/library/alloc ";
  const into = core + "convert/impl#[T][`Into<U>`]into().";
  const toString = alloc + "string/impl#[T][ToString]to_string().";
  const clone = alloc + "string/impl#[String][Clone]clone().";
  const trait = core + "iter/traits/iterator/Iterator#map().";
  const dependency =
    "rust-analyzer cargo foreign 1.0.0 convert/impl#[T][`Into<U>`]into().";
  const calls = [
    ["into", into],
    ["to_string", toString],
    ["clone", clone],
    ["map", trait],
    ["into", dependency],
  ];
  const text = calls.map(([name]) => `x.${name}()`).join("\n");
  const path = "src/lib.rs";
  const documents = [
    {
      path,
      occurrences: calls.map(([name, symbol], line) => ({
        range: [line, 2, line, 2 + name.length],
        symbol,
        roles: 0,
      })),
    },
  ];
  let start = 0;
  const files = [
    {
      path,
      text,
      symbolIds: [],
      result: {
        symbols: [],
        links: calls.map(([name]) => {
          const end = start + 2 + name.length;
          const link = {
            kind: "calls",
            targetName: `x.${name}`,
            range: { start, end },
          };
          start = end + 3;
          return link;
        }),
      },
    },
  ];
  const withoutEvidence = joinScip(documents, files, { procMacroPackages: [] });
  assert.equal(withoutEvidence.libraryAnswers.size, 0);
  const withEvidence = joinScip(
    documents,
    files,
    {
      procMacroPackages: [],
      standardImpls: new Map([
        [into, "convert::<T as Into<U>>::into"],
        [toString, "string::<T as ToString>::to_string"],
        [clone, "<string::String as Clone>::clone"],
        [trait, "unused"],
      ]),
    },
    true,
  );
  assert.deepEqual(
    [...withEvidence.libraryAnswers.get(path)].map(([index, answer]) => [
      index,
      answer.unit,
      answer.symbol,
    ]),
    [
      [0, "core", "convert::<T as Into<U>>::into"],
      [1, "alloc", "string::<T as ToString>::to_string"],
      [2, "alloc", "<string::String as Clone>::clone"],
    ],
  );
  assert.deepEqual(withEvidence.reasons.get(path), [
    "library",
    "library",
    "library",
    "none:trait-declaration",
    "unapplied:library-blanket",
  ]);
});
