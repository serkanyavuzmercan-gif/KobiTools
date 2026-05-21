import { defineConfig } from "vite";
import react from "@vitejs/plugin-react";
import path from "path";
import { fileURLToPath } from "url";

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const desktopRoot = path.resolve(__dirname, "../desktop");

export default defineConfig({
  root: desktopRoot,
  base: "./",
  publicDir: path.join(desktopRoot, "public"),
  build: {
    outDir: path.resolve(__dirname, "dist/web"),
    emptyOutDir: true
  },
  plugins: [react()]
});
