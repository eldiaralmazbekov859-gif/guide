// API входа и регистрации. Без сторонних пакетов, кроме драйвера Neon (подключается в serve.mjs).
import { randomBytes, scryptSync, timingSafeEqual, createHmac } from "node:crypto";

const DAY = 86400;
const b64 = (buf) => Buffer.from(buf).toString("base64url");

/** Хеш пароля: соль + scrypt. Сам пароль нигде не хранится. */
export function hashPassword(password) {
  const salt = randomBytes(16);
  return `${salt.toString("hex")}:${scryptSync(password, salt, 64).toString("hex")}`;
}
export function checkPassword(password, stored) {
  const [saltHex, hashHex] = String(stored).split(":");
  if (!saltHex || !hashHex) return false;
  const expected = Buffer.from(hashHex, "hex");
  const actual = scryptSync(password, Buffer.from(saltHex, "hex"), expected.length);
  return timingSafeEqual(actual, expected);
}

/** Подписанный токен: payload.подпись, живёт 30 дней. */
export function signToken(payload, secret, ttl = 30 * DAY) {
  const body = b64(JSON.stringify({ ...payload, exp: Math.floor(Date.now() / 1000) + ttl }));
  return `${body}.${b64(createHmac("sha256", secret).update(body).digest())}`;
}
export function readToken(token, secret) {
  const [body, sig] = String(token || "").split(".");
  if (!body || !sig) return null;
  const good = b64(createHmac("sha256", secret).update(body).digest());
  if (sig.length !== good.length || !timingSafeEqual(Buffer.from(sig), Buffer.from(good))) return null;
  try {
    const data = JSON.parse(Buffer.from(body, "base64url").toString());
    return data.exp > Date.now() / 1000 ? data : null;
  } catch { return null; }
}

/** Не больше 10 попыток входа в минуту с одного адреса. */
function limiter() {
  const hits = new Map();
  return (ip) => {
    const now = Date.now();
    const list = (hits.get(ip) || []).filter((t) => now - t < 60000);
    list.push(now);
    hits.set(ip, list);
    return list.length <= 10;
  };
}

export function createApi({ sql, secret }) {
  const allowed = limiter();
  let ready;
  const init = () => (ready ||= sql`
    CREATE TABLE IF NOT EXISTS users (
      id SERIAL PRIMARY KEY,
      name TEXT NOT NULL,
      email TEXT UNIQUE NOT NULL,
      password_hash TEXT NOT NULL,
      created_at TIMESTAMPTZ DEFAULT now()
    )`);

  const send = (res, code, data) =>
    res.writeHead(code, { "Content-Type": "application/json; charset=utf-8" }).end(JSON.stringify(data));

  const readJson = (req) => new Promise((resolve, reject) => {
    let raw = "";
    req.on("data", (c) => { raw += c; if (raw.length > 10000) { reject(new Error("big")); req.destroy(); } });
    req.on("end", () => { try { resolve(JSON.parse(raw || "{}")); } catch (e) { reject(e); } });
    req.on("error", reject);
  });

  const session = (user) => ({
    user: { name: user.name, email: user.email },
    token: signToken({ id: user.id }, secret),
  });

  return async function handle(req, res) {
    const path = new URL(req.url, "http://x").pathname;
    try {
      await init();
      if (req.method === "GET" && path === "/api/me") {
        const data = readToken((req.headers.authorization || "").replace(/^Bearer /, ""), secret);
        if (!data) return send(res, 401, { error: "Войдите заново." });
        const [user] = await sql`SELECT id, name, email FROM users WHERE id = ${data.id}`;
        return user ? send(res, 200, { user: { name: user.name, email: user.email } }) : send(res, 401, { error: "Войдите заново." });
      }
      if (req.method !== "POST" || (path !== "/api/register" && path !== "/api/login")) return send(res, 404, { error: "Нет такого адреса." });
      if (!allowed(req.socket.remoteAddress)) return send(res, 429, { error: "Слишком много попыток. Подождите минуту." });

      const body = await readJson(req);
      const email = String(body.email || "").trim().toLowerCase();
      const password = String(body.password || "");
      if (!/^\S+@\S+\.\S+$/.test(email) || email.length > 200) return send(res, 400, { error: "Проверьте почту." });
      if (password.length < 6 || password.length > 200) return send(res, 400, { error: "Пароль должен быть не короче 6 символов." });

      if (path === "/api/register") {
        const name = String(body.name || "").trim();
        if (name.length < 2 || name.length > 60) return send(res, 400, { error: "Введите имя — хотя бы 2 буквы." });
        const [taken] = await sql`SELECT id FROM users WHERE email = ${email}`;
        if (taken) return send(res, 409, { error: "Эта почта уже зарегистрирована. Попробуйте войти." });
        try {
          const [user] = await sql`INSERT INTO users (name, email, password_hash) VALUES (${name}, ${email}, ${hashPassword(password)}) RETURNING id, name, email`;
          return send(res, 201, session(user));
        } catch (e) {
          if (e && e.code === "23505") return send(res, 409, { error: "Эта почта уже зарегистрирована. Попробуйте войти." });
          throw e;
        }
      }

      const [user] = await sql`SELECT id, name, email, password_hash FROM users WHERE email = ${email}`;
      if (!user || !checkPassword(password, user.password_hash)) return send(res, 401, { error: "Неверная почта или пароль." });
      return send(res, 200, session(user));
    } catch (e) {
      console.error("API:", e.message);
      return send(res, 500, { error: "Ошибка сервера. Попробуйте позже." });
    }
  };
}
