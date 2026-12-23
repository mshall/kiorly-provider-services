import { defineConfig } from "vitest/config";
import react from "@vitejs/plugin-react-swc";

/** Server-only build: one self-contained CommonJS file (dist/server.cjs), no client bundle. The shared stylesheets are inlined as they are (no Tailwind pass). */
export default defineConfig({
  plugins: [react()],
  publicDir: false,
  css: { postcss: {} },
  ssr: { noExternal: true, target: "node" },
  build: {
    outDir: "dist", emptyOutDir: true, ssr: true, sourcemap: false, target: "node24", minify: false,
    rollupOptions: { input: "src/server.ts", output: { format: "cjs", entryFileNames: "server.cjs", codeSplitting: false } },
  },
  test: { include: ["test/**/*.test.ts"], environment: "node" },
});
