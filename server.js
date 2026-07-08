/**
 * Servidor local mínimo para testar a API AutoZap.
 * Mantém as chaves no .env (nunca no navegador).
 */
const http = require("http");
const fs = require("fs");
const path = require("path");
const crypto = require("crypto");
const { URL } = require("url");

const PORT = Number(process.env.PORT || 3333);
const ROOT = __dirname;
const PUBLIC_DIR = path.join(ROOT, "public");
const ENV_PATH = path.join(ROOT, ".env");

const API_BASE =
  "https://api.appiautozap.com/functions/v1/public-api";

// Carrega .env simples (sem dependências externas)
loadEnv(ENV_PATH);

const config = {
  apiKey: process.env.AUTOZAP_API_KEY || "",
  apiSecret: process.env.AUTOZAP_API_SECRET || "",
  webhookSecret: process.env.WEBHOOK_SECRET || "",
};

/** Últimos webhooks recebidos — só memória, reinicia com o servidor */
const webhookEvents = [];
const MAX_WEBHOOK_EVENTS = 50;

const server = http.createServer(async (req, res) => {
  try {
    await route(req, res);
  } catch (error) {
    sendJson(res, 500, {
      ok: false,
      error: error.message || "Erro interno",
    });
  }
});

server.listen(PORT, () => {
  console.log("");
  console.log("  AutoZap API Tester");
  console.log(`  Painel:  http://localhost:${PORT}`);
  console.log(`  Webhook: http://localhost:${PORT}/webhook`);
  console.log("");
  console.log(
    config.apiKey && config.apiSecret
      ? "  Chaves API: configuradas"
      : "  Chaves API: FALTANDO — copie .env.example para .env"
  );
  console.log("");
});

async function route(req, res) {
  const url = new URL(req.url, `http://localhost:${PORT}`);
  const pathname = url.pathname;

  if (req.method === "GET" && pathname === "/api/health") {
    return sendJson(res, 200, {
      ok: true,
      configured: Boolean(config.apiKey && config.apiSecret),
      apiBase: API_BASE,
      webhookUrl: `http://localhost:${PORT}/webhook`,
    });
  }

  if (req.method === "GET" && pathname === "/api/webhook-events") {
    return sendJson(res, 200, { ok: true, events: webhookEvents });
  }

  if (req.method === "POST" && pathname === "/webhook") {
    return handleWebhook(req, res);
  }

  if (req.method === "POST" && pathname === "/api/proxy") {
    return handleProxy(req, res);
  }

  if (req.method === "GET") {
    return serveStatic(req, res, pathname);
  }

  sendJson(res, 404, { ok: false, error: "Rota não encontrada" });
}

async function handleProxy(req, res) {
  if (!config.apiKey || !config.apiSecret) {
    return sendJson(res, 400, {
      ok: false,
      error:
        "Configure AUTOZAP_API_KEY e AUTOZAP_API_SECRET no arquivo .env",
    });
  }

  const payload = await readJson(req);
  const method = String(payload.method || "GET").toUpperCase();
  const apiPath = String(payload.path || "");
  const query = payload.query || {};
  const body = payload.body;

  if (!apiPath.startsWith("/")) {
    return sendJson(res, 400, {
      ok: false,
      error: "path deve começar com / (ex: /leads)",
    });
  }

  const targetUrl = new URL(API_BASE + apiPath);
  for (const [key, value] of Object.entries(query)) {
    if (value !== "" && value != null) {
      targetUrl.searchParams.set(key, String(value));
    }
  }

  const headers = {
    "X-Api-Key": config.apiKey,
    "X-Api-Secret": config.apiSecret,
    Accept: "application/json",
  };

  const options = { method, headers };

  if (body && method !== "GET" && method !== "DELETE") {
    headers["Content-Type"] = "application/json";
    options.body = JSON.stringify(body);
  }

  const started = Date.now();
  let response;
  try {
    response = await fetch(targetUrl, {
      ...options,
      signal: AbortSignal.timeout(30_000),
    });
  } catch (error) {
    const elapsedMs = Date.now() - started;
    const isTimeout =
      error.name === "TimeoutError" ||
      error.name === "AbortError" ||
      error.cause?.code === "UND_ERR_CONNECT_TIMEOUT";

    return sendJson(res, 502, {
      ok: false,
      code: isTimeout ? "AUTOZAP_TIMEOUT" : "AUTOZAP_NETWORK",
      error: isTimeout
        ? "Timeout ao contactar a API AutoZap (30s)."
        : "Falha de rede ao contactar a API AutoZap.",
      elapsedMs,
      detail: error.message,
    });
  }

  const text = await response.text();
  const elapsedMs = Date.now() - started;

  let data;
  try {
    data = text ? JSON.parse(text) : null;
  } catch {
    data = text;
  }

  return sendJson(res, 200, {
    ok: response.ok,
    status: response.status,
    elapsedMs,
    request: {
      method,
      url: targetUrl.toString(),
    },
    data,
  });
}

async function handleWebhook(req, res) {
  const rawBody = await readRawBody(req);
  const signature = req.headers["x-autozap-signature"];
  let verified = null;

  if (config.webhookSecret && signature) {
    const expected = crypto
      .createHmac("sha256", config.webhookSecret)
      .update(rawBody)
      .digest("hex");
    verified = timingSafeEqual(signature, expected);
  }

  let parsed = rawBody;
  try {
    parsed = JSON.parse(rawBody);
  } catch {
    // mantém string se não for JSON
  }

  const event = {
    id: crypto.randomUUID(),
    receivedAt: new Date().toISOString(),
    signature: signature || null,
    verified,
    headers: {
      "x-autozap-signature": signature || null,
      "content-type": req.headers["content-type"] || null,
    },
    body: parsed,
  };

  webhookEvents.unshift(event);
  if (webhookEvents.length > MAX_WEBHOOK_EVENTS) {
    webhookEvents.length = MAX_WEBHOOK_EVENTS;
  }

  sendJson(res, 200, { ok: true, received: true });
}

function serveStatic(req, res, pathname) {
  let filePath = pathname === "/" ? "/index.html" : pathname;
  filePath = path.normalize(filePath).replace(/^(\.\.[/\\])+/, "");
  const absolute = path.join(PUBLIC_DIR, filePath);

  if (!absolute.startsWith(PUBLIC_DIR)) {
    return sendJson(res, 403, { ok: false, error: "Forbidden" });
  }

  if (!fs.existsSync(absolute) || fs.statSync(absolute).isDirectory()) {
    return sendJson(res, 404, { ok: false, error: "Arquivo não encontrado" });
  }

  const ext = path.extname(absolute);
  const types = {
    ".html": "text/html; charset=utf-8",
    ".css": "text/css; charset=utf-8",
    ".js": "text/javascript; charset=utf-8",
  };

  res.writeHead(200, { "Content-Type": types[ext] || "application/octet-stream" });
  fs.createReadStream(absolute).pipe(res);
}

function loadEnv(filePath) {
  if (!fs.existsSync(filePath)) return;

  const content = fs.readFileSync(filePath, "utf8");
  for (const line of content.split("\n")) {
    const trimmed = line.trim();
    if (!trimmed || trimmed.startsWith("#")) continue;
    const eq = trimmed.indexOf("=");
    if (eq === -1) continue;
    const key = trimmed.slice(0, eq).trim();
    let value = trimmed.slice(eq + 1).trim();
    if (
      (value.startsWith('"') && value.endsWith('"')) ||
      (value.startsWith("'") && value.endsWith("'"))
    ) {
      value = value.slice(1, -1);
    }
    if (!process.env[key]) process.env[key] = value;
  }
}

function sendJson(res, status, payload) {
  const body = JSON.stringify(payload, null, 2);
  res.writeHead(status, {
    "Content-Type": "application/json; charset=utf-8",
    "Cache-Control": "no-store",
  });
  res.end(body);
}

function readJson(req) {
  return readRawBody(req).then((raw) => {
    if (!raw) return {};
    return JSON.parse(raw);
  });
}

function readRawBody(req) {
  return new Promise((resolve, reject) => {
    const chunks = [];
    req.on("data", (chunk) => chunks.push(chunk));
    req.on("end", () => resolve(Buffer.concat(chunks).toString("utf8")));
    req.on("error", reject);
  });
}

function timingSafeEqual(a, b) {
  const bufA = Buffer.from(String(a));
  const bufB = Buffer.from(String(b));
  if (bufA.length !== bufB.length) return false;
  return crypto.timingSafeEqual(bufA, bufB);
}
