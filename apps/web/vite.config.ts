import path from "node:path";
import { defineConfig } from "vite";
import react from "@vitejs/plugin-react";
import tailwind from "@tailwindcss/vite";

const api = process.env.API_URL ?? "http://127.0.0.1:3000";

export default defineConfig({
  plugins: [react(), tailwind()],
  resolve: {
    alias: {
      "@hexa/shared/permissions": path.resolve(__dirname, "../../packages/shared/src/permissions.ts"),
      "@hexa/shared/billing": path.resolve(__dirname, "../../packages/shared/src/billing.ts"),
      "@hexa/shared/workday": path.resolve(__dirname, "../../packages/shared/src/workday.ts"),
      "@hexa/shared/contractCharges": path.resolve(__dirname, "../../packages/shared/src/contractCharges.ts"),
    },
  },
  server: { port: 5173, proxy: { "/api": { target: api } } },
  build: {
    outDir: "dist",
    sourcemap: false,
    rollupOptions: {
      output: {
        // Long-lived vendor chunks: app deploys no longer invalidate the cached framework code.
        manualChunks(id) {
          if (!id.includes("node_modules")) return undefined;
          if (/[\/]node_modules[\/](react|react-dom|scheduler|react-router|react-router-dom)[\/]/.test(id)) return "vendor-react";
          if (/[\/]node_modules[\/]@tanstack[\/]/.test(id)) return "vendor-query";
          if (/[\/]node_modules[\/](i18next|react-i18next)[\/]/.test(id)) return "vendor-i18n";
          return undefined;
        },
      },
    },
  },
});
