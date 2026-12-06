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

  const leadOpen = el("button", "chat-lead-open", { type: "button" });
  leadOpen.textContent = "✉ Send Carl your project details";

  // Lead form: emails the enquiry to Carl through /api/lead (no AI involved, so it works even when Gemini is down).
  const lead = el("form", "chat-lead", { hidden: "", "aria-label": "Send your project details" });
  const leadTitle = el("h2", "chat-lead-title");
  leadTitle.textContent = "Tell Carl about your project";
  const field = (labelText, control) => {
    const wrap = el("label", "chat-field");
    const caption = el("span");
    caption.textContent = labelText;
    wrap.append(caption, control);
    return wrap;
  };
  const leadEmail = el("input", "chat-lead-input", { type: "email", name: "email", required: "", maxlength: "254", autocomplete: "email", placeholder: "you@company.com" });
  const leadProject = el("textarea", "chat-lead-input", { name: "project", required: "", minlength: "10", maxlength: "1500", rows: "4", placeholder: "What are you building, and what should it do?" });
  const leadBudget = el("select", "chat-lead-input", { name: "budget", required: "" });
  ["Under $2,000", "$2,000 - $5,000", "$5,000 - $10,000", "$10,000+", "Not sure yet"].forEach((label) => {
    const option = el("option", "", { value: label });
    option.textContent = label;
    leadBudget.append(option);
  });
  leadBudget.value = "Not sure yet";
  // Honeypot: hidden from people, tempting to bots.
  const leadTrap = el("input", "chat-trap", { type: "text", name: "website", tabindex: "-1", autocomplete: "off", "aria-hidden": "true" });
  const leadConsent = el("p", "chat-lead-consent");
  leadConsent.textContent = "Your details are emailed to Carl only so he can reply. Nothing is stored on this site.";
  const leadStatus = el("p", "chat-lead-status", { role: "status" });
  const leadBack = el("button", "chat-lead-back", { type: "button" });
  leadBack.textContent = "Back to chat";
  const leadSubmit = el("button", "chat-send", { type: "submit" });
  leadSubmit.textContent = "Send";
  const leadActions = el("div", "chat-lead-actions");
  leadActions.append(leadBack, leadSubmit);
  lead.append(leadTitle, field("Your email", leadEmail), field("Your project", leadProject), field("Budget range (USD)", leadBudget), leadTrap, leadConsent, leadStatus, leadActions);

  panel.append(header, log, chips, leadOpen, form, lead, note);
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


  // Offline answers, used when the AI is unreachable, rate limited, or not configured yet.
  // Facts mirror the FAQ and services on the page. First matching topic wins, so keep specific ones first.
  const FALLBACKS = [
    { re: /\b(pesos?|php|peso)\b|bayad|payment plan|how to pay|pay in/i, text: "Yes, local clients can pay in Philippine pesos. Prices are listed in USD because Carl also works with clients abroad; after scoping you get the quote in PHP." },
    { re: /price|pricing|cost|how much|quote|budget|rate|magkano|presyo|\$/i, text: "Projects start at $1,900 for an admin dashboard, $4,900 for an MVP, and $7,900 for a mobile app with an API. These are starting points: after scoping you get a clear written quote, and the scope can be adjusted to fit your budget." },
    { re: /how long|timeline|weeks?|duration|deadline|turnaround|gaano katagal|gano katagal|\bkailan\b/i, text: "Typical timelines: an MVP takes 6-8 weeks, a mobile app with an API 8-12 weeks, and an admin dashboard 2-4 weeks. You get a timeline for your own project as part of the scope." },
    { re: /\bown(s|ed|er|ers|ership)?\b|source code|code ownership|lock.?in|handover|hand over/i, text: "You own the code 100%. At launch Carl hands over the source code, deployments, and accounts, so you're never locked in." },
    { re: /support|maintenance|after launch|after the launch|bug fix|warranty/i, text: "Every project includes one month of free post-launch support for bug fixes and small adjustments. After that, you can agree on a next phase if you want to keep building." },
    { re: /process|how (does|do) (it|you) work|steps|workflow|paano ito gumagana/i, text: "1) A free 15-minute call to get a rough scope, timeline, and budget range. 2) A written scope and a clear quote agreed before any work starts. 3) Building with regular demos so feedback comes early. 4) Launch and handover of the code, deployments, and accounts." },
    { re: /idea|no design|designs?|specs?|not sure what|just starting/i, text: "An idea is enough. Scoping is part of the work: Carl turns your idea into features, screens, and a plan. You don't need designs or technical specs to start." },
    { re: /tech|stack|framework|language|next\.?js|react|laravel|node|flutter|supabase|postgres|ai |llm|chatbot/i, text: "Carl mostly uses Next.js and React for web, React Native (and Flutter) for iOS and Android, and Laravel or Node.js with PostgreSQL or Supabase on the backend. He also builds AI features like matching and chatbots, and picks what fits your product rather than what's trendy." },
    { re: /project|portfolio|work|built|case stud|sample|proyekto/i, text: "Recent work includes LeSgo Courier (Android app on Google Play), Ibaan GIS (a government land and property system), Clinforce AI (healthcare recruitment), FPL4FLIGHT (offline-first aviation paperwork), Pili AdheSeal, SmartVend, BangkokFinds, and Achievia Admin. See the Projects section of this page for details." },
    { re: /abroad|outside|international|remote|timezone|time zone|norway|overseas/i, text: "Yes, Carl works remotely with clients outside the Philippines; his work is live in the Philippines and Norway. You agree on overlapping hours for calls and keep everything else async." },
    { re: /who (is|are)|who.s|about|experience|background|carl|sino|where.*(based|from)|location/i, text: "Carl Kelvin Manahan is a freelance software engineer from San Jose del Monte, Bulacan, Philippines. He builds web apps, mobile apps, and admin dashboards end to end, and works directly with you from the first call to launch day. He's also a Software Engineer at Corestack Technologies." },
    { re: /book|call|hire|contact|email|reach|available|availability|start|schedule|mag-?hire|kontak/i, contact: true, text: "The easiest way to start is a free 15-minute call: no commitment, no sales pitch. You leave with a rough scope, timeline, and budget range." },
    { re: /^\s*(hi|hello|hey|yo|kumusta|musta|good (morning|afternoon|evening))\b/i, text: "Hi! Ask me about Carl's services, pricing, timelines, or projects." },
  ];

  const fallbackAnswer = (text) => FALLBACKS.find((item) => item.re.test(text)) || null;

  const addFallback = (item) => {
    const bubble = addMessage("assistant", item.text);
    if (item.contact) {
      const links = [];
      if (bookingUrl) links.push(["Book a free call", bookingUrl, true]);
      if (email) links.push([email, `mailto:${email}`, false]);
      links.forEach(([label, href, external], index) => {
        bubble.append(document.createTextNode(index ? " · " : "\n"));
        const link = el("a", "", { href });
        if (external) link.setAttribute("target", "_blank"), link.setAttribute("rel", "noreferrer");
        link.textContent = label;
        bubble.append(link);
      });
    }
    history.push({ role: "assistant", text: item.text });
  };

  const errorText = (status) => {
    if (status === 429) return "You've sent a lot of messages. Please wait a few minutes.";
    return "I couldn't answer just now.";
  };

  const ask = async (raw) => {
    const text = raw.trim();
    if (!text || pending) return;
    chips.hidden = true;
    track("chat_message");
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
        const item = fallbackAnswer(text);
        if (item) addFallback(item);
        else {
          history.pop();
          addError(errorText(response.status));
        }
      } else {
        history.push({ role: "assistant", text: data.reply });
        addMessage("assistant", data.reply);
      }
    } catch {
      typing.remove();
      const item = fallbackAnswer(text);
      if (item) addFallback(item);
      else {
        history.pop();
        addError("I couldn't reach the server.");
      }
    } finally {
      clearTimeout(timer);
      controller = null;
      setPending(false);
      if (!panel.hidden) input.focus();
    }
  };

  // Vercel Analytics custom event; sends the event name only, never message text.
  const track = (name) => {
    if (typeof window.va === "function") window.va("event", { name });
  };

  const setOpen = (open) => {
    if (open) track("chat_open");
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

  const showLead = (open) => {
    lead.hidden = !open;
    [log, form, leadOpen].forEach((node) => (node.hidden = open));
    chips.hidden = open || history.length > 0;
    leadStatus.textContent = "";
    leadStatus.classList.remove("is-error");
    if (open) {
      track("lead_open");
      leadEmail.focus();
    } else {
      input.focus();
    }
  };

  const setLeadStatus = (text, isError = false) => {
    leadStatus.textContent = text;
    leadStatus.classList.toggle("is-error", isError);
  };

  // Last resort when /api/lead is unavailable: the same details in the visitor's own email app.
  const showMailtoFallback = (payload) => {
    setLeadStatus("I couldn't send it automatically. ", true);
    if (!email) return;
    const body = `Email: ${payload.email}\nBudget: ${payload.budget}\n\nProject:\n${payload.project}`;
    const link = el("a", "", { href: `mailto:${email}?subject=${encodeURIComponent("Project enquiry")}&body=${encodeURIComponent(body)}` });
    link.textContent = "Send it from your email app instead";
    leadStatus.append(link);
  };

  const submitLead = async (event) => {
    event.preventDefault();
    if (leadSubmit.disabled) return;
    const payload = { email: leadEmail.value.trim(), project: leadProject.value.trim(), budget: leadBudget.value, website: leadTrap.value };
    leadSubmit.disabled = true;
    setLeadStatus("Sending…");
    const abort = new AbortController();
    const timer = setTimeout(() => abort.abort(), REQUEST_TIMEOUT_MS);
    try {
      const response = await fetch("/api/lead", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify(payload),
        signal: abort.signal,
      });
      const data = await response.json().catch(() => null);
      if (response.ok) {
        track("lead_submit");
        leadEmail.value = leadProject.value = "";
        showLead(false);
        addMessage("assistant", "Thanks! I've sent your details to Carl. He usually replies within 24 hours.");
      } else if (response.status === 422) {
        setLeadStatus(data?.error?.message || "Please check your details.", true);
      } else if (response.status === 429) {
        setLeadStatus("Too many attempts. Please try again later.", true);
      } else {
        showMailtoFallback(payload);
      }
    } catch {
      showMailtoFallback(payload);
    } finally {
      clearTimeout(timer);
      leadSubmit.disabled = false;
    }
  };

  leadOpen.addEventListener("click", () => showLead(true));
  leadBack.addEventListener("click", () => showLead(false));
  lead.addEventListener("submit", submitLead);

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
