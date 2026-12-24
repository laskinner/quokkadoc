/**
 * Sign in to Grok the way Zed does: the user approves their xAI account,
 * and this page keeps the session. No API key.
 */

const SESSION_KEY = "quokkadoc-grok-session";
const DEVICE_GRANT = "urn:ietf:params:oauth:grant-type:device_code";
const REFRESH_BUFFER_MS = 120000;

let refreshTask = null;

export function loadSession() {
  try {
    const raw = localStorage.getItem(SESSION_KEY);
    if (!raw) return null;
    const session = JSON.parse(raw);
    if (
      !session ||
      typeof session.access_token !== "string" ||
      typeof session.refresh_token !== "string"
    ) {
      return null;
    }
    return session;
  } catch {
    return null;
  }
}

export function signOut() {
  localStorage.removeItem(SESSION_KEY);
  refreshTask = null;
}

export function accountLabel(session = loadSession()) {
  if (!session) return "";
  return session.email ? `Signed in as ${session.email}` : "Signed in";
}

/** Access token, refreshing it when it is close to expiry. */
export async function accessToken() {
  const session = loadSession();
  if (!session) throw new Error("Sign in to use Grok.");
  if (Number(session.expires_at) > Date.now() + REFRESH_BUFFER_MS)
    return session.access_token;
  if (!refreshTask)
    refreshTask = refresh(session).finally(() => {
      refreshTask = null;
    });
  return refreshTask;
}

/**
 * Open xAI's sign-in page and wait until this page receives a session.
 * Call this from the button click so the new tab is allowed.
 * @param {AbortSignal} [signal]
 * @param {(url: string) => void} [onUrl] called when the new tab was blocked
 */
export async function signIn(signal, onUrl) {
  const tab = window.open("about:blank", "_blank");
  let device;
  try {
    device = await postJson("/auth/xai/device", {});
  } catch (err) {
    tab?.close();
    throw err;
  }
  const url = device.verification_uri_complete || device.verification_uri;
  if (typeof url !== "string" || !device.device_code) {
    tab?.close();
    throw new Error("xAI did not start sign-in. Try again.");
  }
  if (tab) tab.location.href = url;
  else if (onUrl) onUrl(url);

  const deadline = Date.now() + (Number(device.expires_in) || 1800) * 1000;
  let waitMs = Math.max(5, Number(device.interval) || 5) * 1000;
  while (Date.now() < deadline) {
    await sleep(waitMs, signal);
    const data = await postToken({
      grant_type: DEVICE_GRANT,
      device_code: device.device_code,
    });
    if (data.access_token) return saveTokens(data, null);
    if (data.error === "authorization_pending") continue;
    if (data.error === "slow_down") {
      waitMs += 5000;
      continue;
    }
    const message = data.error_description || data.error || "Sign-in failed.";
    throw new Error(typeof message === "string" ? message : "Sign-in failed.");
  }
  throw new Error("Sign-in timed out. Try again.");
}

async function refresh(session) {
  const data = await postToken({
    grant_type: "refresh_token",
    refresh_token: session.refresh_token,
  });
  if (!data.access_token) {
    signOut();
    throw new Error("Your Grok sign-in expired. Sign in again.");
  }
  const saved = saveTokens(data, session.email || null);
  return saved.access_token;
}

function saveTokens(data, previousEmail) {
  const session = {
    access_token: data.access_token,
    refresh_token: data.refresh_token || loadSession()?.refresh_token,
    expires_at: Date.now() + (Number(data.expires_in) || 3600) * 1000,
    email: emailFromIdToken(data.id_token) || previousEmail || null,
  };
  if (!session.refresh_token)
    throw new Error("xAI did not return a session. Sign in again.");
  localStorage.setItem(SESSION_KEY, JSON.stringify(session));
  return session;
}

function emailFromIdToken(idToken) {
  if (typeof idToken !== "string") return null;
  const part = idToken.split(".")[1];
  if (!part) return null;
  try {
    const padded = part.replaceAll("-", "+").replaceAll("_", "/");
    const json = JSON.parse(atob(padded));
    return typeof json.email === "string" ? json.email : null;
  } catch {
    return null;
  }
}

async function postJson(path, body) {
  const data = await postToken(body, path);
  if (data.error) {
    const message = data.error_description || data.error;
    throw new Error(
      typeof message === "string" ? message : "Sign-in could not start.",
    );
  }
  return data;
}

async function postToken(body, path = "/auth/xai/token") {
  let res;
  try {
    res = await fetch(path, {
      method: "POST",
      headers: {
        "Content-Type": "application/json",
        Accept: "application/json",
      },
      body: JSON.stringify(body),
    });
  } catch {
    throw new Error("Sign-in could not start. Use npm start, then try again.");
  }
  const data = await res.json().catch(() => ({}));
  if (res.status === 404) {
    throw new Error("Sign-in could not start. Use npm start, then try again.");
  }
  return data;
}

function sleep(ms, signal) {
  return new Promise((resolve, reject) => {
    const timer = setTimeout(() => {
      signal?.removeEventListener("abort", onAbort);
      resolve();
    }, ms);
    const onAbort = () => {
      clearTimeout(timer);
      reject(new Error("Sign-in cancelled."));
    };
    if (signal?.aborted) onAbort();
    else signal?.addEventListener("abort", onAbort, { once: true });
  });
}
