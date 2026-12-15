import { defineConfig } from "vite";
import react from "@vitejs/plugin-react";

// npm run dev: сайт на :5173, а запросы /api уходят на сервер входа (npm start с PORT=3000)
export default defineConfig({
  plugins: [react()],
  server: { proxy: { "/api": "http://localhost:3000" } },
});
