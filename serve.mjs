// Сайт + вход через Neon: node serve.mjs  → http://localhost:5173
// Без DATABASE_URL сайт работает как раньше (демо-вход в браузере).
import { createServer } from "node:http";
import { readFile } from "node:fs/promises";
import { readFileSync, existsSync } from "node:fs";
import { extname, join, normalize } from "node:path";
import { fileURLToPath } from "node:url";
import { randomBytes } from "node:crypto";

const here = fileURLToPath(new URL(".", import.meta.url));

// Мини-чтение файла .env (строки вида КЛЮЧ=значение)
const envFile = join(here, ".env");
if (existsSync(envFile)) {
  for (const line of readFileSync(envFile, "utf8").split(/\r?\n/)) {
    const m = line.match(/^\s*([A-Z_]+)\s*=\s*(.*?)\s*$/);
    if (m && !(m[1] in process.env)) process.env[m[1]] = m[2].replace(/^["']|["']$/g, "");
  }
}

let api = null;
if (process.env.DATABASE_URL) {
  try {
    const { neon } = await import("@neondatabase/serverless");
    const { createApi } = await import("./server/api.mjs");
    const secret = process.env.AUTH_SECRET || randomBytes(32).toString("hex");
    if (!process.env.AUTH_SECRET) console.warn("AUTH_SECRET не задан: после перезапуска все выйдут из аккаунтов. Добавьте его в .env.");
    api = createApi({ sql: neon(process.env.DATABASE_URL), secret });
    console.log("Neon подключён: вход и регистрация работают через сервер.");
  } catch (e) {
    console.error("Не удалось подключить Neon:", e.message, "\nВыполните: npm install");
  }
} else {
  console.log("DATABASE_URL не задан: работает демо-вход в браузере.");
}

const root = join(here, "offline");
const types = { ".html": "text/html; charset=utf-8", ".js": "text/javascript; charset=utf-8", ".css": "text/css; charset=utf-8" };
const port = Number(process.env.PORT) || 5173;

createServer(async (req, res) => {
  const url = new URL(req.url, "http://x");
  if (url.pathname.startsWith("/api/")) {
    if (api) return api(req, res);
    return res.writeHead(503, { "Content-Type": "application/json" }).end(JSON.stringify({ error: "Сервер входа не настроен." }));
  }
  const path = normalize(decodeURIComponent(url.pathname)).replace(/^([/\\])+/, "");
  const file = join(root, path === "" ? "index.html" : path);
  if (!file.startsWith(root)) { res.writeHead(403).end(); return; }
  try {
    const body = await readFile(file);
    res.writeHead(200, { "Content-Type": types[extname(file)] || "application/octet-stream" }).end(body);
  } catch {
    res.writeHead(404).end("Не найдено");
  }
}).listen(port, () => console.log(`Сайт открыт: http://localhost:${port}`));
