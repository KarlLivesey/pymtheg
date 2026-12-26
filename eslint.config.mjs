// SPDX-License-Identifier: MIT
// @ts-check
// ESLint flat configuration. Prettier owns formatting; this file only enables
// correctness and maintainability rules.
import js from "@eslint/js";
import { defineConfig, globalIgnores } from "eslint/config";
import prettier from "eslint-config-prettier/flat";
import reactHooks from "eslint-plugin-react-hooks";
import globals from "globals";
import tseslint from "typescript-eslint";

export default defineConfig(
  globalIgnores([
    // Generated output.
    "dist/",
    "dist-web/",
    "web/dist/",
    "web/src/generated/",
    // Local notes and analysis artifacts outside the source tree.
    "private/",
    ".pymtheg-architecture/",
    ".codegraph/",
    // Historical implementation evidence and research are preserved as recorded.
    "evidence/",
    "research/",
    // Source projects that the analyser reads as test input. The .mjs harness
    // modules beside them are test code and stay linted.
    "test/fixtures/**/*.{js,cjs,jsx,ts,mts,cts,tsx}",
  ]),

  {
    linterOptions: { reportUnusedDisableDirectives: "error" },
  },

  // Every file: the recommended JavaScript correctness rules.
  js.configs.recommended,

  // Node.js modules: CLI and server source, tests, scripts and tooling.
  {
    files: ["**/*.{js,mjs,cjs,ts}"],
    ignores: ["web/src/**"],
    languageOptions: { globals: globals.node },
  },

  // What the product knows and does (designs, plans, the code graph) is used
  // by every surface and depends on none of them.
  {
    files: [
      "src/{analysis,architecture,backends,behaviour,contracts,editing,graph,language,project,reporting,semantic,shared,storage}/**",
    ],
    rules: {
      "no-restricted-imports": [
        "error",
        {
          patterns: [
            {
              group: ["**/studio/*", "**/mcp/*", "**/cli/*"],
              message:
                "The CLI, the MCP server and Studio use this code, not the other way round: move what is shared below them.",
            },
          ],
        },
      ],
      // The same for one that is loaded only when it is needed.
      "no-restricted-syntax": [
        "error",
        {
          selector:
            "ImportExpression[source.value=/[\\u002F](studio|mcp|cli)[\\u002F]/], ImportExpression > TemplateLiteral > TemplateElement[value.raw=/[\\u002F](studio|mcp|cli)[\\u002F]/]",
          message:
            "The CLI, the MCP server and Studio use this code, not the other way round: move what is shared below them.",
        },
      ],
    },
  },

  // Browser tests run in Node and pass callbacks that execute in the page.
  {
    files: ["test/*.browser.{mjs,ts}", "test/browser-journey.ts"],
    languageOptions: { globals: { ...globals.node, ...globals.browser } },
  },

  // Tests must not depend on machine speed or load (AGENTS.md): no deadline,
  // sleep or clock read. A wait that never ends is a hang for the runner to
  // report; product timeouts under test run on a controlled clock. A
  // condition with no event to wait on polls through test/until.ts.
  {
    files: ["test/**/*.{mjs,ts}"],
    ignores: [
      "test/fixtures/**",
      "test/until.ts",
      // Lifts the MCP client's default request deadline for every test.
      "test/isolated-config.ts",
      // Records event-loop delay as an observation; asserts nothing on it.
      "test/browser-journey.ts",
    ],
    rules: {
      "no-restricted-syntax": [
        "error",
        {
          selector:
            "Property[key.name='timeout'][value.type='Literal'][value.value!=0], Property[key.name='timeout'][value.type!='Literal']",
          message:
            "No deadline in a test: a wait that never ends is the runner's to report.",
        },
        {
          selector: "CallExpression[callee.name='setTimeout']",
          message:
            "No sleep in a test: wait for the event, or poll with test/until.ts.",
        },
        {
          selector:
            "MemberExpression[object.name=/^(Date|performance)$/][property.name='now'], MemberExpression[object.name='AbortSignal'][property.name='timeout'], ImportDeclaration[source.value='node:timers/promises']",
          message:
            "No clock in a test: use an operation count or a controlled clock.",
        },
      ],
    },
  },

  // TypeScript: recommended rules with type information from the project's
  // own tsconfig files.
  {
    files: ["**/*.{ts,tsx,mts,cts}"],
    ignores: ["test/*.ts"],
    extends: [tseslint.configs.recommendedTypeChecked],
    languageOptions: {
      parserOptions: {
        projectService: { allowDefaultProject: ["web/vite.config.ts"] },
        tsconfigRootDir: import.meta.dirname,
      },
    },
  },

  // Acceptance driver: the steps read the product's own parsed output (CLI
  // --json, HTTP bodies, MCP answers) as `Json`, the type JSON.parse gives,
  // because that shape is what each step checks and a wrong one must read as
  // a failed expectation. Only the rules on using such untyped values are off.
  {
    files: ["scripts/acceptance/driver*.ts"],
    rules: {
      "@typescript-eslint/no-unsafe-argument": "off",
      "@typescript-eslint/no-unsafe-assignment": "off",
      "@typescript-eslint/no-unsafe-call": "off",
      "@typescript-eslint/no-unsafe-member-access": "off",
      "@typescript-eslint/no-unsafe-return": "off",
    },
  },

  // Test helpers: their types come from the build's declarations, which the
  // lint job does not build, so they get the rules that need no type
  // information; `tsc -p test/tsconfig.json` (npm run build) checks types.
  {
    files: ["test/*.ts"],
    extends: [tseslint.configs.recommended],
  },

  // Browser application.
  {
    files: ["web/src/**/*.{ts,tsx}"],
    extends: [reactHooks.configs.flat.recommended],
    languageOptions: { globals: globals.browser },
    // Missing dependencies fail lint like every other finding.
    rules: { "react-hooks/exhaustive-deps": "error" },
  },

  // Turn off any rule that would compete with Prettier.
  prettier,
);
