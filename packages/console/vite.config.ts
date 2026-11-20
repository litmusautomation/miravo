import path from "node:path";
import { ADMIN_API_PREFIX } from "@miravo/shared/admin";
import tailwindcss from "@tailwindcss/vite";
import react from "@vitejs/plugin-react";
import { defineConfig } from "vite";
import { consoleFontPreloadHtmlPlugin } from "./vite-font-preload-plugin";

const apiTarget = process.env.MIRAVO_API_URL ?? "http://127.0.0.1:8080";

export default defineConfig({
  plugins: [tailwindcss(), react(), consoleFontPreloadHtmlPlugin()],

  resolve: {
    alias: {
      "@": path.resolve(__dirname, "./src"),
      "@miravo/shared/admin": path.resolve(__dirname, "../shared/src/admin"),
      "@miravo/shared": path.resolve(__dirname, "../shared"),
    },
  },

  server: {
    proxy: {
      [ADMIN_API_PREFIX]: { target: apiTarget, ws: true, changeOrigin: true },
    },
    warmup: {
      clientFiles: ["./src/App.tsx", "./src/pages/factory.tsx", "./src/stores/engine-store.ts"],
    },
  },

  build: {
    outDir: "dist",
    target: "es2022",
    sourcemap: false,
    rollupOptions: {
      output: {
        manualChunks(id) {
          if (!id.includes("node_modules")) return undefined;
          if (id.includes("/recharts/")) return "vendor-charts";
          if (id.includes("@tanstack/react-table")) return "vendor-table";
          if (id.includes("@base-ui/react")) return "vendor-ui";
          return undefined;
        },
      },
    },
  },
});
