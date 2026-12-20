import { defineConfig } from "vitest/config";

const stub = (name) => new URL(`./tests/stubs/${name}.js`, import.meta.url).pathname;

export default defineConfig({
  resolve: { alias: { herdr: stub("herdr"), "gpui-kit": stub("gpui-kit"), "gpui-base": stub("gpui-base") } },
  test: { include: ["tests/**/*.test.js"], testTimeout: 20_000, preserveSymlinks: true },
});
