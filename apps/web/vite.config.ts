import tailwindcss from "@tailwindcss/vite";
import react from "@vitejs/plugin-react";
import { defineConfig } from "vite";
import { viteSingleFile } from "vite-plugin-singlefile";

// `vite build --mode preview` → one self-contained HTML file (for sharing a demo link).
export default defineConfig(({ mode }) => ({
  plugins: [react(), tailwindcss(), ...(mode === "preview" ? [viteSingleFile()] : [])],
  server: { port: 5173, proxy: { "/api": "http://localhost:8787" } },
  // The Firebase CLI sets GCLOUD_PROJECT while it deploys; any other build is for staging.
  define: { "import.meta.env.VITE_FIREBASE_PROJECT": JSON.stringify(process.env.GCLOUD_PROJECT ?? "") },
  build: { target: "es2022", outDir: mode === "preview" ? "dist-preview" : "dist" },
}));
