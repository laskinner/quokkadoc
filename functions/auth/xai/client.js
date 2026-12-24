/**
 * Public xAI client used by Zed and the Grok CLI. No client secret.
 * auth.x.ai does not send CORS headers, so the browser calls these
 * routes on the same origin and this server forwards them.
 */
export const XAI_CLIENT_ID = "b1a00492-073a-47ea-816f-4c329264a828";
export const XAI_SCOPE =
  "openid profile email offline_access grok-cli:access api:access";
export const DEVICE_URL = "https://auth.x.ai/oauth2/device/code";
export const TOKEN_URL = "https://auth.x.ai/oauth2/token";
