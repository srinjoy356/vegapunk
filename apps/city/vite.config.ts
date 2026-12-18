import { existsSync, readFileSync } from "node:fs";
import { resolve } from "node:path";
import { defineConfig, type Plugin } from "vite";

function serveFixtureLedger(): Plugin {
  const fixturePath = resolve(__dirname, "../../fixtures/dev-ledger.jsonl");
  return {
    name: "vegapunk-fixture-ledger",
    configureServer(server) {
      server.middlewares.use("/dev-ledger.jsonl", (_req, res, next) => {
        if (!existsSync(fixturePath)) {
          next();
          return;
        }
        res.setHeader("Content-Type", "application/x-ndjson; charset=utf-8");
        res.end(readFileSync(fixturePath, "utf8"));
      });
    },
  };
}

export default defineConfig({
  base: "./",
  plugins: [serveFixtureLedger()],
  server: {
    port: 5173,
    strictPort: true,
  },
  build: {
    outDir: "dist/web",
    sourcemap: true,
  },
});
