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

  // Browser tests run in Node and pass callbacks that execute in the page.
  {
    files: ["test/*.browser.mjs", "test/browser-journey.mjs"],
    languageOptions: { globals: { ...globals.node, ...globals.browser } },
  },

  // TypeScript: recommended rules with type information from the project's
  // own tsconfig files.
  {
    files: ["**/*.{ts,tsx,mts,cts}"],
    extends: [tseslint.configs.recommendedTypeChecked],
    languageOptions: {
      parserOptions: {
        projectService: { allowDefaultProject: ["web/vite.config.ts"] },
        tsconfigRootDir: import.meta.dirname,
      },
    },
  },

  // Browser application.
  {
    files: ["web/src/**/*.{ts,tsx}"],
    extends: [reactHooks.configs.flat.recommended],
    languageOptions: { globals: globals.browser },
    // Use the same counted baseline and error gate for missing dependencies.
    rules: { "react-hooks/exhaustive-deps": "error" },
  },

  // Turn off any rule that would compete with Prettier.
  prettier,
);
