// SPDX-License-Identifier: MIT
// A value of anonymous struct type whose embedded type is in a failed file,
// reached by any route: a named field follows only its own type, so it is
// clean; a member only an embedded type can supply, or a named field of the
// failed type, fails with the failed file as its cause. Every route passes
// `go build ./...` (Go 1.27.4) with the failing line removed from p/bad.go.
import assert from "node:assert/strict";
import { test } from "node:test";
import { project } from "./fixtures/graph-go/harness.mjs";

const MOD = "module example.com/m\n\ngo 1.22\n";
const lines = (...items) => [...items, ""].join("\n");
const ST = "struct{ p.T; B *bytes.Buffer; F p.T }";
// [route, the value expression, declarations inside Use]
const ROUTES = [
  ["package-level var", "PS"],
  ["parameter", "arg"],
  ["result", "mk()"],
  ["func value result", "fv()"],
  ["field of another struct", "o.in"],
  ["array element", "a[1]", `var a [2]${ST}`],
  ["slice element", "sl[0]"],
  ["map element", 'm["a"]', `var m map[string]${ST}`],
  ["channel element", "(<-c)", `var c chan ${ST}`],
  ["pointer to it", "ptr"],
  ["alias", "al", "var al AL"],
  ["builtin new", `new(${ST})`],
  ["builtin append", `append(sl, ${ST}{})[0]`],
  ["named func type", "ft()"],
  ["alias of a slice type", "sa[0]"],
  ["second result", "s2", `_, s2 := mk2()`],
  ["package-level function variable", "fn()"],
  ["method", "h.Get()"],
  ["method value", "g()", "g := h.Get"],
  ["function slice element", "fns[0]()"],
];
const MEMBERS = [".B.Write(nil)", ".M()", ".F.M()"];

test("every route to an anonymous struct value: a named field is clean, an embedded member or a failed field fails", async () => {
  const body = ROUTES.flatMap(([, expr, decls]) => [
    ...(decls ? [`\t${decls}`] : []),
    ...MEMBERS.map((member) => `\t${expr}${member}`),
  ]);
  const { links } = await project({
    "go.mod": MOD,
    "p/bad.go": lines(
      "package p",
      "type T struct{}",
      "func (T) M() {}",
      "func Broken() { (( }",
    ),
    "q/q.go": lines(
      "package q",
      "import (",
      '\t"bytes"',
      '\t"time"',
      '\t"example.com/m/p"',
      ")",
      `type AL = ${ST}`,
      `var PS ${ST}`,
      `type O struct{ in ${ST} }`,
      `type FT func() ${ST}`,
      `type SA = []${ST}`,
      "type H struct{}",
      `func (H) Get() ${ST} { return ${ST}{} }`,
      `var fn func() ${ST}`,
      `var fns []func() ${ST}`,
      `func mk() ${ST} { return ${ST}{} }`,
      `func mk2() (int, ${ST}) { return 0, ${ST}{} }`,
      `func Use(arg ${ST}, fv func() ${ST}, o O, ptr *${ST}, sl []${ST}, ft FT, sa SA, h H, km map[${ST}]int) {`,
      ...body,
      `\tfor _, v := range sl {`,
      ...MEMBERS.map((member) => `\t\tv${member}`),
      "\t}",
      "\tfor k := range km {",
      ...MEMBERS.map((member) => `\t\tk${member}`),
      "\t}",
      "}",
      // An alias of an anonymous struct, and an alias of a map whose key
      // failed: only the value is used.
      "type W = struct{ F p.T; bytes.Buffer }",
      "type MT = map[p.T]time.Time",
      "func Aliases(w W, mt MT) {",
      "\tw.Write(nil)",
      "\tw.F.M()",
      "\tfor _, t := range mt {",
      "\t\tt.IsZero()",
      "\t}",
      "}",
    ),
  });
  const link = (text) => {
    const found = links.filter(
      (item) =>
        item.file === "q/q.go" && item.kind === "calls" && item.at === text,
    );
    assert.equal(found.length, 1, `${text}: ${found.length}`);
    return found[0];
  };
  const routes = [
    ...ROUTES.map(([route, expr]) => [route, expr]),
    ["range value", "v"],
    ["map key in range", "k"],
  ];
  for (const [route, expr] of routes) {
    // The named field B does not depend on p.T: plainly unresolved (bytes is
    // outside the project).
    const clean = link(`${expr}.B.Write`);
    assert.equal(clean.target, null, route);
    assert.equal(clean.data.reason, undefined, route);
    assert.equal(clean.data.cause, undefined, route);
    // M can only come from the embedded p.T; the named field F is a p.T.
    for (const member of [".M", ".F.M"]) {
      const failed = link(`${expr}${member}`);
      assert.equal(failed.data.reason, "invalid-code", `${route} ${member}`);
      assert.deepEqual(failed.data.cause, { files: ["p/bad.go"] }, route);
    }
  }
  assert.equal(link("w.Write").data.reason, undefined);
  assert.equal(link("t.IsZero").data.reason, undefined);
  assert.equal(link("w.F.M").data.reason, "invalid-code");
});
