// SPDX-License-Identifier: MIT
import Ajv from "ajv";
import standalone from "ajv/dist/standalone/index.js";
import { mkdirSync, readFileSync, writeFileSync } from "node:fs";

const schema = JSON.parse(readFileSync("docs/report.schema.json", "utf8"));
// Studio only displays the first problem. Stop there even on large imports.
const ajv = new Ajv({ allErrors: false, code: { source: true, esm: true } });
const validate = ajv.compile(schema);
mkdirSync("web/src/generated", { recursive: true });
writeFileSync("web/src/generated/report.js", standalone(ajv, validate));
