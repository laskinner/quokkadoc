import { DEVICE_URL, XAI_CLIENT_ID, XAI_SCOPE } from "./client.js";
import { proxyForm } from "./proxy.js";

export async function onRequestPost() {
  return proxyForm(DEVICE_URL, {
    client_id: XAI_CLIENT_ID,
    scope: XAI_SCOPE,
  });
}
