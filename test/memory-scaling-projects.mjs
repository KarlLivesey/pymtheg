// SPDX-License-Identifier: MIT
// M0: generated projects for the graph memory-scaling test. Each language's
// project is made of units of UNIT files (a TypeScript tsconfig package, a Go
// package, a Rust crate), every file the same size, so a 50-file and a
// 500-file project share the same largest file and the same largest unit and
// differ only in how many units there are. Unit 0 is a library the first file
// of every other unit imports, so links cross units without making any unit's
// closure grow with the project.
import { mkdir, writeFile } from "node:fs/promises";
import { dirname, join } from "node:path";

export const UNIT = 10;

async function put(root, path, text) {
  await mkdir(dirname(join(root, path)), { recursive: true });
  await writeFile(join(root, path), text);
}

const typescript = {
  async project(root, units) {
    await put(root, "package.json", '{ "name": "gen", "private": true }\n');
    for (let unit = 0; unit < units; unit++) {
      await put(
        root,
        `packages/p${unit}/tsconfig.json`,
        '{ "compilerOptions": { "strict": true, "lib": ["es2020"], "types": [] }, "include": ["src"] }\n',
      );
      for (let file = 0; file < UNIT; file++)
        await put(
          root,
          `packages/p${unit}/src/f${file}.ts`,
          typescript.file(unit, file),
        );
    }
  },
  file(unit, file) {
    const previous =
      file > 0
        ? `import { helper${file - 1} as previous } from "./f${file - 1}";\n`
        : unit > 0
          ? `import { helper0 as previous } from "../../p0/src/f0";\n`
          : `const previous = (n: number): number => n;\n`;
    return `${previous}
export interface Shape${file} {
  id: number;
  name: string;
}
export class Item${file} {
  constructor(readonly value: number) {}
  total(shape: Shape${file}): number {
    return this.value + shape.id;
  }
}
export function helper${file}(n: number): number {
  return new Item${file}(n).total({ id: n, name: "x" }) + previous(n);
}
`;
  },
};

const go = {
  async project(root, units) {
    await put(root, "go.mod", "module example.com/gen\n\ngo 1.22\n");
    for (let unit = 0; unit < units; unit++)
      for (let file = 0; file < UNIT; file++)
        await put(root, `p${unit}/f${file}.go`, go.file(unit, file));
  },
  file(unit, file) {
    const imports = file === 0 && unit > 0;
    const previous =
      file > 0 ? `Func${file - 1}(n)` : imports ? "p0.Func0(n)" : "n";
    return `package p${unit}
${imports ? '\nimport "example.com/gen/p0"\n' : ""}
type Item${file} struct {
	Value int
	Name  string
}

func (item Item${file}) Total(id int) int {
	return item.Value + id
}

func Func${file}(n int) int {
	return Item${file}{Value: n, Name: "x"}.Total(n) + ${previous}
}
`;
  },
};

const rust = {
  async project(root, units) {
    await put(
      root,
      "Cargo.toml",
      '[workspace]\nmembers = ["crates/*"]\nresolver = "2"\n',
    );
    for (let unit = 0; unit < units; unit++) {
      await put(
        root,
        `crates/c${unit}/Cargo.toml`,
        `[package]\nname = "c${unit}"\nversion = "0.1.0"\nedition = "2021"\n${unit > 0 ? '\n[dependencies]\nc0 = { path = "../c0" }\n' : ""}`,
      );
      for (let file = 0; file < UNIT; file++)
        await put(
          root,
          `crates/c${unit}/src/${file === 0 ? "lib" : `f${file}`}.rs`,
          rust.file(unit, file),
        );
    }
  },
  file(unit, file) {
    const modules =
      file === 0
        ? Array.from(
            { length: UNIT - 1 },
            (_, index) => `pub mod f${index + 1};\n`,
          ).join("")
        : "";
    const previous =
      file > 1
        ? `crate::f${file - 1}::func${file - 1}(n)`
        : file === 1
          ? "crate::func0(n)"
          : unit > 0
            ? "c0::func0(n)"
            : "n";
    return `${modules}pub struct Item${file} {
    pub value: i64,
    pub name: &'static str,
}

impl Item${file} {
    pub fn total(&self, id: i64) -> i64 {
        self.value + id
    }
}

pub fn func${file}(n: i64) -> i64 {
    Item${file} { value: n, name: "x" }.total(n) + ${previous}
}
`;
  },
};

/** Writes a project of `files` files (a multiple of UNIT) in `language`. */
export async function generate(language, root, files) {
  const generator = { typescript, go, rust }[language];
  await generator.project(root, files / UNIT);
}
