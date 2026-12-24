import js from "@eslint/js";
import prettier from "eslint-config-prettier";
import reactHooks from "eslint-plugin-react-hooks";
import reactRefresh from "eslint-plugin-react-refresh";
import globals from "globals";
import tseslint from "typescript-eslint";

/** Flat ESLint config for the TanStack Start app-builder template. */
export default tseslint.config(
  {
    ignores: [
      "dist/**",
      ".output/**",
      ".vercel/**",
      ".nitro/**",
      "node_modules/**",
      "src/routeTree.gen.ts",
      // Synced from the private recipe repo on every build (scripts/sync-private.mjs).
      // Lint them at the source, not here: fixes made in this tree are overwritten.
      "src/lib/private/**",
      "scripts/private/**",
      // three.js, copied as published (MIT, see its LICENSE): linted upstream, not here.
      "public/buzzy/vendor/**",
      // An archive of old BeeZilla material (docs/beezilla-archive/README.md), kept as it
      // was found; its website export is not app code.
      "docs/beezilla-archive/**",
    ],
  },
  js.configs.recommended,
  ...tseslint.configs.recommended,
  {
    files: ["**/*.{ts,tsx,js,jsx,mjs,cjs}"],
    languageOptions: {
      ecmaVersion: 2022,
      globals: { ...globals.browser, ...globals.node },
    },
    plugins: {
      "react-hooks": reactHooks,
      "react-refresh": reactRefresh,
    },
    rules: {
      ...reactHooks.configs.recommended.rules,
      "react-refresh/only-export-components": [
        "warn",
        { allowConstantExport: true },
      ],
      "@typescript-eslint/no-unused-vars": [
        "warn",
        { argsIgnorePattern: "^_", varsIgnorePattern: "^_" },
      ],
      "@typescript-eslint/no-explicit-any": "off",
    },
  },
  {
    // Electron's preload runs in the sandboxed renderer ahead of any module loader
    // that could do ESM: `require` is the only import form it can use. Everything else
    // under desktop/ is linted as normal.
    files: ["desktop/**/*.cjs"],
    rules: { "@typescript-eslint/no-require-imports": "off" },
  },
  {
    // The Linux server has no React in it (its `use` is a TLS helper), and its checks look for
    // control characters in names and headers on purpose.
    files: ["linux/**/*.mjs"],
    rules: { "react-hooks/rules-of-hooks": "off", "no-control-regex": "off" },
  },
  // Disable rules that conflict with Prettier formatting.
  prettier,
);
