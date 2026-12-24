/** Forward a form body to auth.x.ai and return JSON without upstream cookies. */
export async function proxyForm(url, fields) {
  const body = new URLSearchParams(fields);
  let upstream;
  try {
    upstream = await fetch(url, {
      method: "POST",
      headers: {
        "Content-Type": "application/x-www-form-urlencoded",
        Accept: "application/json",
      },
      body,
    });
  } catch {
    return json({ error: "sign_in_unavailable", error_description: "Could not reach xAI." }, 502);
  }
  const text = await upstream.text();
  return new Response(text || "{}", {
    status: upstream.status,
    headers: {
      "Content-Type": "application/json",
      "Cache-Control": "no-store",
    },
  });
}

export function json(payload, status) {
  return new Response(JSON.stringify(payload), {
    status,
    headers: {
      "Content-Type": "application/json",
      "Cache-Control": "no-store",
    },
  });
}
