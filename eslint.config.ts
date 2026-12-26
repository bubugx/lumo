import js from "@eslint/js";
import prettier from "eslint-config-prettier";
import globals from "globals";
import tseslint from "typescript-eslint";

export default tseslint.config(
  {
    ignores: [
      "**/node_modules/**",
      "**/dist/**",
      "**/target/**",
      "**/vendor/**",
      "**/public/**",
      "**/assets/**",
      "**/gen/**",
      "work/**",
      ".lumo/sessions/**",
      ".lumo/worktrees/**",
      "**/.editor-test-*/**",
      ".tools/**",
      "**/.expo/**",
      "**/.cache/**",
      "**/.vite/**",
      "coverage/**",
      "test-results/**",
      "playwright-report/**",
      "apps/mobile/android/**",
      "apps/mobile/ios/**",
      "plugins/*/index.js",
    ],
  },
  js.configs.recommended,
  ...tseslint.configs.recommended,
  {
    languageOptions: { globals: { ...globals.browser, ...globals.node } },
    rules: {
      "no-empty": ["error", { allowEmptyCatch: true }],
      "no-unused-vars": "off",
      "no-case-declarations": "off",
      "@typescript-eslint/no-unused-vars": "off",
      "@typescript-eslint/no-explicit-any": "off",
      "@typescript-eslint/no-require-imports": "off",
      "@typescript-eslint/no-empty-object-type": "off",
      "@typescript-eslint/ban-ts-comment": "error",
      "prefer-const": "error",
      "no-var": "error",
    },
  },
  {
    files: [
      "apps/**/*.{js,jsx,mjs,cjs}",
      "packages/**/*.{js,jsx,mjs,cjs}",
      "plugins/**/*.{js,jsx,mjs,cjs}",
    ],
    ignores: [
      "**/scripts/**",
      "**/fixtures/**",
      "**/build.mjs",
      "**/*.config.{js,mjs,cjs}",
      "apps/mobile/plugins/*.cjs",
      "plugins/*/tests/{native,browser,browser-smoke,agent-peer}.mjs",
    ],
    rules: {
      "no-restricted-syntax": [
        "error",
        {
          selector: "Program",
          message:
            "业务源码和测试请使用 TypeScript（.ts / .tsx）；JavaScript 仅用于运行或构建脚本。",
        },
      ],
    },
  },
  {
    files: ["scripts/lumo-next/motion.js"],
    // The renderer concatenates this script inside the shared film scaffold.
    languageOptions: {
      globals: Object.fromEntries(
        [
          "alpha",
          "enter",
          "txt",
          "C",
          "latin",
          "kicker",
          "title",
          "body",
          "shadow",
          "rr",
          "dot",
          "c",
          "imgs",
          "revealText",
          "font",
          "orb",
          "frame",
          "pill",
          "smooth",
          "cursor",
          "lerp",
          "highlight",
          "route",
          "clamp",
        ].map((name) => [name, "readonly"]),
      ),
    },
  },
  prettier,
);
