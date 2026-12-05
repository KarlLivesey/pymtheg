// SPDX-License-Identifier: MIT
import test from "node:test";
import assert from "node:assert/strict";
import * as bufferBases from "../dist/studio/buffer-base.js";
test("another window cannot move the save precondition of a clean or edited stale buffer", () => {
  for (const text of ["original", "original plus local edit"]) {
    const bases = bufferBases.createSourceBufferBases();
    bufferBases.loaded(bases, "a.pym", "original-hash");
    assert.equal(
      bufferBases.observed(
        bases,
        { path: "a.pym", text: "other window", hash: "other-hash" },
        text,
      ),
      true,
    );
    assert.equal(
      bufferBases.expected(bases, "a.pym", "other-hash"),
      "original-hash",
    );
    // The server can now refuse against other-hash instead of silently replacing it.
    assert.notEqual(bufferBases.expected(bases, "a.pym", null), "other-hash");
    bufferBases.loaded(bases, "a.pym", "other-hash"); // explicit user adoption, not a disk event
    assert.equal(bufferBases.expected(bases, "a.pym", null), "other-hash");
  }
});
test("owned saves advance the base without accepting later external changes or undoing a reload", () => {
  const bases = bufferBases.createSourceBufferBases();
  bufferBases.loaded(bases, "a.pym", "old");
  bufferBases.acknowledged(bases, "a.pym", "old", "saved");
  assert.equal(bufferBases.expected(bases, "a.pym", null), "saved");
  assert.equal(
    bufferBases.observed(
      bases,
      { path: "a.pym", text: "external", hash: "external" },
      "saved plus newer typing",
    ),
    true,
  );
  assert.equal(bufferBases.expected(bases, "a.pym", null), "saved");
  bufferBases.loaded(bases, "a.pym", "reviewed");
  bufferBases.acknowledged(bases, "a.pym", "old", "saved");
  assert.equal(bufferBases.expected(bases, "a.pym", null), "reviewed");
});
test("identical content and new-file events can be acknowledged without fabricating a different baseline", () => {
  const bases = bufferBases.createSourceBufferBases();
  bufferBases.loaded(bases, "new.pym", null);
  assert.equal(bufferBases.expected(bases, "new.pym", "disk"), null);
  assert.equal(
    bufferBases.observed(
      bases,
      { path: "new.pym", text: "same", hash: "same-hash" },
      "same",
    ),
    false,
  );
  assert.equal(bufferBases.expected(bases, "new.pym", null), "same-hash");
  assert.equal(
    bufferBases.observed(
      bases,
      { path: "unopened.pym", text: "read later", hash: "fresh" },
      undefined,
    ),
    false,
  );
  assert.equal(bufferBases.expected(bases, "unopened.pym", null), "fresh");
});
