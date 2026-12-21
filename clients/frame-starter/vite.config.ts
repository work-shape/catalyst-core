import tailwindcss from "@tailwindcss/vite";
import react from "@vitejs/plugin-react";
import { defineConfig } from "vite";
import { sampleInstance } from "./src/sample-instance";

export default defineConfig({
  plugins: [sampleInstance(), react(), tailwindcss()],
  resolve: { dedupe: ["react", "react-dom"] }
});
