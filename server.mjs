/**
 * Static file server plus the two xAI sign-in routes.
 * auth.x.ai rejects browser calls (no CORS), so sign-in is same-origin.
 */
import { createReadStream, existsSync, statSync } from "node:fs";
import { createServer } from "node:http";
import { extname, join, normalize, sep } from "node:path";
import { fileURLToPath } from "node:url";
import { DEVICE_URL, TOKEN_URL, XAI_CLIENT_ID, XAI_SCOPE } from "./functions/auth/xai/client.js";

const root = fileURLToPath(new URL(".", import.meta.url));
const port = Number(process.env.PORT || 8787);
const DEVICE_GRANT = "urn:ietf:params:oauth:grant-type:device_code";

const types = {
  ".html": "text/html; charset=utf-8",
  ".js": "text/javascript; charset=utf-8",
  ".css": "text/css; charset=utf-8",
  ".wasm": "application/wasm",
  ".json": "application/json; charset=utf-8",
  ".svg": "image/svg+xml",
  ".png": "image/png",
  ".ico": "image/x-icon",
  ".txt": "text/plain; charset=utf-8",
  ".md": "text/markdown; charset=utf-8",
};

const server = createServer(async (req, res) => {
  try {
    const url = new URL(req.url || "/", "http://127.0.0.1");
    if (req.method === "POST" && (url.pathname === "/auth/xai/device" || url.pathname === "/auth/xai/token")) {
      await handleAuth(req, res, url.pathname);
      return;
    }
    if (req.method !== "GET" && req.method !== "HEAD") {
      sendJson(res, 405, { error: "method_not_allowed" });
      return;
    }
    serveStatic(req, res, url.pathname);
  } catch {
    sendJson(res, 500, { error: "server_error" });
  }
});

server.listen(port, "127.0.0.1", () => {
  console.log(`QuokkaDoc http://127.0.0.1:${port}`);
});

async function handleAuth(req, res, pathname) {
  const raw = await readBody(req, 8192);
  let payload = {};
  if (raw) {
    try {
      payload = JSON.parse(raw);
    } catch {
      sendJson(res, 400, { error: "invalid_request" });
      return;
    }
  }
  const fields =
    pathname === "/auth/xai/device"
      ? { client_id: XAI_CLIENT_ID, scope: XAI_SCOPE }
      : tokenFields(payload);
  if (!fields) {
    sendJson(res, 400, { error: "unsupported_grant_type" });
    return;
  }
  const upstreamUrl = pathname === "/auth/xai/device" ? DEVICE_URL : TOKEN_URL;
  let upstream;
  try {
    upstream = await fetch(upstreamUrl, {
      method: "POST",
      headers: {
        "Content-Type": "application/x-www-form-urlencoded",
        Accept: "application/json",
      },
      body: new URLSearchParams(fields),
    });
  } catch {
    sendJson(res, 502, { error: "sign_in_unavailable", error_description: "Could not reach xAI." });
    return;
  }
  const text = await upstream.text();
  res.writeHead(upstream.status, {
    "Content-Type": "application/json",
    "Cache-Control": "no-store",
  });
  res.end(text || "{}");
}

function tokenFields(payload) {
  if (payload?.grant_type === DEVICE_GRANT && typeof payload.device_code === "string") {
    return {
      grant_type: DEVICE_GRANT,
      client_id: XAI_CLIENT_ID,
      device_code: payload.device_code,
    };
  }
  if (payload?.grant_type === "refresh_token" && typeof payload.refresh_token === "string") {
    return {
      grant_type: "refresh_token",
      client_id: XAI_CLIENT_ID,
      refresh_token: payload.refresh_token,
    };
  }
  return null;
}

function serveStatic(req, res, pathname) {
  const decoded = decodeURIComponent(pathname);
  const rel = decoded === "/" ? "index.html" : decoded.replace(/^\/+/, "");
  const path = normalize(join(root, rel));
  if (path !== root && !path.startsWith(root.endsWith(sep) ? root : root + sep)) {
    sendJson(res, 403, { error: "forbidden" });
    return;
  }
  if (!existsSync(path) || !statSync(path).isFile()) {
    sendJson(res, 404, { error: "not_found" });
    return;
  }
  const type = types[extname(path)] || "application/octet-stream";
  res.writeHead(200, { "Content-Type": type, "Cache-Control": "no-cache" });
  if (req.method === "HEAD") {
    res.end();
    return;
  }
  createReadStream(path).pipe(res);
}

function readBody(req, limit) {
  return new Promise((resolve, reject) => {
    const chunks = [];
    let size = 0;
    req.on("data", (chunk) => {
      size += chunk.length;
      if (size > limit) {
        reject(new Error("body too large"));
        req.destroy();
        return;
      }
      chunks.push(chunk);
    });
    req.on("end", () => resolve(Buffer.concat(chunks).toString("utf8")));
    req.on("error", reject);
  });
}

function sendJson(res, status, payload) {
  res.writeHead(status, {
    "Content-Type": "application/json",
    "Cache-Control": "no-store",
  });
  res.end(JSON.stringify(payload));
}
