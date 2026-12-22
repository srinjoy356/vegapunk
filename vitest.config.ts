import { defineConfig } from "vitest/config";

export default defineConfig({
  test: {
    environment: "node",
    include: [
      "packages/**/*.test.ts",
      "apps/**/*.test.ts",
      "apps/**/*.test.tsx",
      "scripts/**/*.test.ts",
    ],
    testTimeout: 30000,
    coverage: {
      provider: "v8",
      reporter: ["text", "lcov", "json-summary"],
      reportsDirectory: "./coverage",
      include: ["packages/*/src/**/*.ts", "apps/*/src/**/*.{ts,tsx}", "scripts/**/*.ts"],
      exclude: [
        "**/*.test.ts",
        "**/*.spec.ts",
        "**/dist/**",
        "apps/city/src/main.ts",
        "apps/city/src/main.tsx",
        "apps/city/src/index.ts",
        "apps/city/src/render/**",
        "apps/city/src/ui/EggheadCity.tsx",
        "apps/city/src/ui/NightModeEffectsLayer.tsx",
        "apps/city/src/ui/Scene.tsx",
        "apps/city/src/ui/Sprites.tsx",
        "apps/city/src/ui/Agent.tsx",
        "apps/city/src/ui/PixelUiIcons.tsx",
        "apps/city/src/ui/ShiftAudioPlayer.tsx",
        "apps/city/src/ui/AgentMovement.ts",
        "apps/city/src/ui/comicExportShim.ts",
        "apps/city/src/ui/speechBriefingShim.ts",
        "apps/city/src/ui/uiAssets.ts",
        "apps/city/src/ui/city-types.ts",
        "apps/city/src/state/types.ts"
      ]
    }
  }
});
