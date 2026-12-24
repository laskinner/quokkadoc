import { TOKEN_URL, XAI_CLIENT_ID } from "./client.js";
import { json, proxyForm } from "./proxy.js";

const DEVICE_GRANT = "urn:ietf:params:oauth:grant-type:device_code";

export async function onRequestPost({ request }) {
  let payload;
  try {
    payload = await request.json();
  } catch {
    return json({ error: "invalid_request" }, 400);
  }
  const grant = payload?.grant_type;
  if (grant === DEVICE_GRANT && typeof payload.device_code === "string") {
    return proxyForm(TOKEN_URL, {
      grant_type: DEVICE_GRANT,
      client_id: XAI_CLIENT_ID,
      device_code: payload.device_code,
    });
  }
  if (grant === "refresh_token" && typeof payload.refresh_token === "string") {
    return proxyForm(TOKEN_URL, {
      grant_type: "refresh_token",
      client_id: XAI_CLIENT_ID,
      refresh_token: payload.refresh_token,
    });
  }
  return json({ error: "unsupported_grant_type" }, 400);
}
