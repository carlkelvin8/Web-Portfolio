// Chat assistant widget. Talks to POST /api/chat (see api/chat.js); the Gemini key never reaches the browser.
// All message text is written with textContent, so model output can never inject markup.
(() => {
  if (window.__chatWidget) return;
  window.__chatWidget = true;

  const ENDPOINT = "/api/chat";
  const MAX_CHARS = 500;
  const REQUEST_TIMEOUT_MS = 25000;
  const GREETING = "Hi! I'm Carl's assistant. Ask me about his services, pricing, timelines, or projects.";
  const SUGGESTIONS = ["How much does an MVP cost?", "How long does a project take?", "Which projects has Carl built?"];

  const config = (() => {
    try {
      return JSON.parse(document.getElementById("site-config")?.textContent || "{}");
    } catch {
      return {};
    }
  })();
  const email = config.email || "";
  const bookingUrl = config.BOOKING_URL || "";

  const el = (tag, className, attrs = {}) => {
    const node = document.createElement(tag);
    if (className) node.className = className;
    for (const [key, value] of Object.entries(attrs)) node.setAttribute(key, value);
    return node;
  };

  const launcher = el("button", "chat-launcher", { type: "button", "aria-expanded": "false", "aria-controls": "chat-panel" });
  launcher.append(el("span", "chat-launcher-dot", { "aria-hidden": "true" }));
  const launcherLabel = el("span", "chat-launcher-label");
  launcherLabel.textContent = "Ask Carl's assistant";
  launcher.append(launcherLabel);

  const panel = el("section", "chat-panel", { id: "chat-panel", role: "dialog", "aria-label": "Chat with Carl's assistant", hidden: "" });
  const header = el("header", "chat-header");
  const title = el("div", "chat-title");
  const titleMain = el("strong");
  titleMain.textContent = "Carl's assistant";
  const titleSub = el("span");
  titleSub.textContent = "AI · answers about services & projects";
  title.append(titleMain, titleSub);
  const close = el("button", "chat-close", { type: "button", "aria-label": "Close chat" });
  close.textContent = "✕";
  header.append(title, close);

  const log = el("div", "chat-log", { role: "log", "aria-live": "polite", "aria-relevant": "additions" });
  const chips = el("div", "chat-chips");

  const form = el("form", "chat-form", { autocomplete: "off" });
  const input = el("textarea", "chat-input", { rows: "1", maxlength: String(MAX_CHARS), placeholder: "Type your question…", "aria-label": "Your message", enterkeyhint: "send" });
  const send = el("button", "chat-send", { type: "submit", "aria-label": "Send message" });
  send.textContent = "Send";
  form.append(input, send);

  const note = el("p", "chat-note");
  note.textContent = "AI can make mistakes. For a real quote, book a free call.";

  panel.append(header, log, chips, form, note);
  document.body.append(launcher, panel);

  const history = []; // { role: "user" | "assistant", text }
  let pending = false;
  let controller = null;

  const scrollDown = () => {
    log.scrollTop = log.scrollHeight;
  };

  const addMessage = (role, text) => {
    const bubble = el("div", `chat-msg chat-msg-${role}`);
    bubble.textContent = text;
    log.append(bubble);
    scrollDown();
    return bubble;
  };

  const addError = (text) => {
    const bubble = el("div", "chat-msg chat-msg-error");
    bubble.append(document.createTextNode(`${text} `));
    if (email) {
      const mail = el("a", "", { href: `mailto:${email}` });
      mail.textContent = "Email Carl";
      bubble.append(mail);
    }
    if (bookingUrl) {
      if (email) bubble.append(document.createTextNode(" or "));
      const book = el("a", "", { href: bookingUrl, target: "_blank", rel: "noreferrer" });
      book.textContent = "book a call";
      bubble.append(book);
    }
    log.append(bubble);
    scrollDown();
  };

  const setPending = (value) => {
    pending = value;
    send.disabled = value;
    form.classList.toggle("is-pending", value);
  };

  const resize = () => {
    input.style.height = "auto";
    input.style.height = `${Math.min(input.scrollHeight, 120)}px`;
  };

  const errorText = (status) => {
    if (status === 429) return "You've sent a lot of messages. Please wait a few minutes.";
    return "I couldn't answer just now.";
  };

  const ask = async (raw) => {
    const text = raw.trim();
    if (!text || pending) return;
    chips.hidden = true;
    addMessage("user", text);
    history.push({ role: "user", text });
    input.value = "";
    resize();
    setPending(true);

    const typing = el("div", "chat-msg chat-msg-assistant chat-typing", { "aria-label": "Assistant is typing" });
    typing.append(el("i"), el("i"), el("i"));
    log.append(typing);
    scrollDown();

    controller = new AbortController();
    const timer = setTimeout(() => controller.abort(), REQUEST_TIMEOUT_MS);
    try {
      const response = await fetch(ENDPOINT, {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ messages: history.slice(-12) }),
        signal: controller.signal,
      });
      const data = await response.json().catch(() => null);
      typing.remove();
      if (!response.ok || typeof data?.reply !== "string") {
        history.pop();
        addError(errorText(response.status));
      } else {
        history.push({ role: "assistant", text: data.reply });
        addMessage("assistant", data.reply);
      }
    } catch {
      typing.remove();
      history.pop();
      addError("I couldn't reach the server.");
    } finally {
      clearTimeout(timer);
      controller = null;
      setPending(false);
      if (!panel.hidden) input.focus();
    }
  };

  const setOpen = (open) => {
    panel.hidden = !open;
    launcher.setAttribute("aria-expanded", String(open));
    document.documentElement.classList.toggle("chat-open", open);
    if (open) {
      input.focus();
    } else {
      launcher.focus();
    }
  };

  addMessage("assistant", GREETING);
  SUGGESTIONS.forEach((question) => {
    const chip = el("button", "chat-chip", { type: "button" });
    chip.textContent = question;
    chip.addEventListener("click", () => ask(question));
    chips.append(chip);
  });

  launcher.addEventListener("click", () => setOpen(panel.hidden));
  close.addEventListener("click", () => setOpen(false));
  panel.addEventListener("keydown", (event) => {
    if (event.key === "Escape") setOpen(false);
  });
  form.addEventListener("submit", (event) => {
    event.preventDefault();
    ask(input.value);
  });
  input.addEventListener("input", resize);
  input.addEventListener("keydown", (event) => {
    if (event.key === "Enter" && !event.shiftKey && !event.isComposing) {
      event.preventDefault();
      ask(input.value);
    }
  });
})();
