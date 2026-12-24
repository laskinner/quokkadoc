/**
 * Chat grounded in the library. Each question searches the documents.
 * Grok also sees the conversation, so follow-ups stay about the chat.
 */

import {
  accessToken,
  accountLabel,
  loadSession,
  signIn,
  signOut,
} from "./grok-auth.js";

const MODELS = {
  xai: [
    { id: "grok-4.7", label: "Grok 4.7" },
    { id: "grok-4.6", label: "Grok 4.6" },
    { id: "grok-4.5", label: "Grok 4.5" },
    { id: "grok-build-0.1", label: "Grok Build 0.1" },
  ],
  gemini: [
    { id: "gemini-2.5-flash", label: "Gemini 2.5 Flash" },
    { id: "gemini-2.5-pro", label: "Gemini 2.5 Pro" },
    { id: "gemini-2.5-flash-lite", label: "Gemini 2.5 Flash-Lite" },
  ],
};

const MODEL_PREFIX = "quokkadoc-chat-model-";
const PROVIDER_KEY = "quokkadoc-chat-provider";
const GEMINI_NOTE =
  "Gemini sign-in is not available here. Google does not let a website use your Gemini plan. Switch to Grok and sign in.";

/**
 * @param {{ retrieve: (query: string) => Promise<{ fileName: string, index: number, page: number | null, text: string }[]> }} options
 */
export function bindChat(options) {
  const status = document.getElementById("chat-status");
  const messages = document.getElementById("chat-messages");
  const form = document.getElementById("chat-form");
  const input = document.getElementById("chat-input");
  const send = document.getElementById("chat-send-btn");
  const provider = document.getElementById("chat-provider");
  const model = document.getElementById("chat-model");
  const signInBtn = document.getElementById("chat-sign-in");
  const signOutBtn = document.getElementById("chat-sign-out");
  const account = document.getElementById("chat-account-label");

  let busy = false;
  let libraryBusy = false;
  let signingIn = false;
  /** @type {{ role: "user" | "assistant", text: string }[]} */
  const transcript = [];
  /** @type {AbortController | null} */
  let signInAbort = null;

  localStorage.removeItem("quokkadoc-chat-key-gemini");
  localStorage.removeItem("quokkadoc-chat-key-xai");

  function setStatus(message, kind = "") {
    if (!status) return;
    status.textContent = message;
    status.className = `status${kind ? ` ${kind}` : ""}`;
  }

  function selectedProvider() {
    const value =
      provider instanceof HTMLSelectElement ? provider.value : "xai";
    return value === "gemini" ? "gemini" : "xai";
  }

  function fillModels() {
    if (!(model instanceof HTMLSelectElement)) return;
    const id = selectedProvider();
    const saved = localStorage.getItem(MODEL_PREFIX + id);
    model.replaceChildren();
    for (const item of MODELS[id]) {
      const option = document.createElement("option");
      option.value = item.id;
      option.textContent = item.label;
      model.appendChild(option);
    }
    model.value = MODELS[id].some((item) => item.id === saved)
      ? saved
      : MODELS[id][0].id;
  }

  function paintAccount(announce = true) {
    const grok = selectedProvider() === "xai";
    const session = grok ? loadSession() : null;
    if (signInBtn instanceof HTMLButtonElement) {
      signInBtn.hidden = !grok || Boolean(session);
      signInBtn.disabled = signingIn;
      signInBtn.textContent = signingIn ? "Signing in…" : "Sign in";
    }
    if (signOutBtn instanceof HTMLButtonElement) {
      signOutBtn.hidden = !grok || !session;
      signOutBtn.disabled = signingIn;
    }
    if (account) account.textContent = grok ? accountLabel(session) : "";
    if (!announce) return;
    if (signingIn) {
      setStatus(
        "Finish signing in in the other tab. This page continues on its own.",
      );
      return;
    }
    if (!grok) {
      setStatus(GEMINI_NOTE);
      return;
    }
    setStatus(
      session
        ? `${accountLabel(session)}. Search first so chat can use those passages.`
        : "Sign in to use Grok.",
    );
  }

  function syncDisabled() {
    const ready =
      selectedProvider() === "xai" && Boolean(loadSession()) && !signingIn;
    if (input instanceof HTMLTextAreaElement)
      input.disabled = busy || libraryBusy || !ready;
    if (send instanceof HTMLButtonElement) {
      send.disabled =
        busy ||
        libraryBusy ||
        !ready ||
        !(input instanceof HTMLTextAreaElement && input.value.trim());
    }
  }

  function refresh() {
    fillModels();
    paintAccount();
    syncDisabled();
  }

  function appendMessage(role, text) {
    if (!messages) return;
    const li = document.createElement("li");
    li.className = `copilot-message ${role}`;
    const who =
      role === "user"
        ? "You"
        : selectedProvider() === "xai"
          ? "Grok"
          : "Gemini";
    li.innerHTML = `
      <span class="copilot-message-role">${who}</span>
      <p class="copilot-message-text">${escapeHtml(text)}</p>`;
    messages.appendChild(li);
    messages.scrollTop = messages.scrollHeight;
  }

  async function sendMessage() {
    if (!(input instanceof HTMLTextAreaElement)) return;
    const question = input.value.trim();
    if (!question || busy || selectedProvider() !== "xai" || !loadSession())
      return;
    const modelId =
      model instanceof HTMLSelectElement ? model.value : MODELS.xai[0].id;
    localStorage.setItem(MODEL_PREFIX + "xai", modelId);
    localStorage.setItem(PROVIDER_KEY, "xai");

    const history = transcript.slice(-10);
    transcript.push({ role: "user", text: question });
    appendMessage("user", question);
    input.value = "";
    busy = true;
    syncDisabled();
    setStatus("Searching your documents…");
    try {
      const hits = (
        await options.retrieve(retrievalText(history, question))
      ).slice(0, 8);
      setStatus("Thinking…");
      const token = await accessToken();
      const answer = await askGrok(modelId, token, history, question, hits);
      transcript.push({ role: "assistant", text: answer });
      appendMessage("assistant", answer);
      setStatus(
        hits.length
          ? `Answered from ${hits.length} passage${hits.length === 1 ? "" : "s"}.`
          : "Answered without a matching passage.",
        "ok",
      );
    } catch (err) {
      const message =
        err instanceof Error ? err.message : "Chat request failed.";
      appendMessage("assistant", message);
      setStatus(message, "error");
      paintAccount(false);
    } finally {
      busy = false;
      syncDisabled();
    }
  }

  async function beginSignIn() {
    if (signingIn || selectedProvider() !== "xai") return;
    signInAbort?.abort();
    signInAbort = new AbortController();
    signingIn = true;
    refresh();
    let failed = false;
    try {
      await signIn(signInAbort.signal, (url) => {
        setStatus(`Pop-up blocked. Open this page and approve access: ${url}`);
      });
    } catch (err) {
      if (signInAbort?.signal.aborted) return;
      failed = true;
      const message = err instanceof Error ? err.message : "Sign-in failed.";
      setStatus(message, "error");
    } finally {
      signingIn = false;
      signInAbort = null;
      fillModels();
      paintAccount(!failed);
      syncDisabled();
    }
  }

  if (provider instanceof HTMLSelectElement) {
    const saved = localStorage.getItem(PROVIDER_KEY);
    provider.value = saved === "gemini" ? "gemini" : "xai";
    provider.addEventListener("change", () => {
      signInAbort?.abort();
      signingIn = false;
      localStorage.setItem(PROVIDER_KEY, selectedProvider());
      refresh();
    });
  }
  model?.addEventListener("change", () => {
    if (model instanceof HTMLSelectElement) {
      localStorage.setItem(MODEL_PREFIX + selectedProvider(), model.value);
    }
  });
  signInBtn?.addEventListener("click", () => {
    beginSignIn();
  });
  signOutBtn?.addEventListener("click", () => {
    signInAbort?.abort();
    signingIn = false;
    signOut();
    refresh();
  });
  input?.addEventListener("input", syncDisabled);
  form?.addEventListener("submit", (event) => {
    event.preventDefault();
    sendMessage();
  });

  refresh();

  return {
    setLibraryBusy(next) {
      libraryBusy = next;
      syncDisabled();
    },
  };
}

function escapeHtml(value) {
  return String(value)
    .replaceAll("&", "&amp;")
    .replaceAll("<", "&lt;")
    .replaceAll(">", "&gt;")
    .replaceAll('"', "&quot;");
}

const SYSTEM = `You are Grok, helping someone read their own documents.

Retrieved passages from their library are below. When you state a fact from a document, cite the passage number like [1]. Use the passages for questions about those documents. If they do not cover it, say you could not find it in the library in one short sentence. Do not invent clauses.

Questions about this conversation, including why an earlier reply was wrong, are about the chat. Answer those from the messages. Do not claim the documents are silent on the conversation.

Answer the question in plain language. Do not open by announcing what the passages contain or do not contain.`;

/** Follow-ups about the chat should still search for the document they were discussing. */
export function retrievalText(history, question) {
  const previous =
    [...history].reverse().find((message) => message.role === "user")?.text ||
    "";
  const aboutChat =
    /\b(you|your answer|before|incorrect|wrong|wtf|just said)\b/i.test(
      question,
    );
  if (aboutChat && previous) return `${previous}\n${question}`;
  return question;
}

function formatPassages(hits) {
  if (!hits.length) return "Retrieved passages: none.";
  return hits
    .map((hit, i) => {
      const page = hit.page == null ? "" : `, page ${hit.page}`;
      return `[${i + 1}] ${hit.fileName}, chunk ${hit.index + 1}${page}\n${hit.text}`;
    })
    .join("\n\n");
}

/**
 * @param {{ role: "user" | "assistant", text: string }[]} history
 * @param {{ fileName: string, index: number, page: number | null, text: string }[]} hits
 */
export function buildGrokMessages(history, question, hits) {
  return [
    { role: "system", content: `${SYSTEM}\n\n${formatPassages(hits)}` },
    ...history.map((message) => ({
      role: message.role,
      content: message.text,
    })),
    { role: "user", content: question },
  ];
}

async function askGrok(modelId, token, history, question, hits) {
  const res = await fetch("https://api.x.ai/v1/chat/completions", {
    method: "POST",
    headers: {
      "Content-Type": "application/json",
      Authorization: `Bearer ${token}`,
    },
    body: JSON.stringify({
      model: modelId,
      messages: buildGrokMessages(history, question, hits),
    }),
  });
  const data = await res.json().catch(() => ({}));
  if (!res.ok) {
    const message = data?.error?.message || data?.error || data?.message;
    throw new Error(
      typeof message === "string"
        ? message
        : `Grok request failed (${res.status}).`,
    );
  }
  const text = data?.choices?.[0]?.message?.content;
  if (typeof text !== "string" || !text.trim())
    throw new Error("Grok returned an empty answer.");
  return text.trim();
}
