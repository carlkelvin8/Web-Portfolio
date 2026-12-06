// POST /api/lead — emails a project enquiry from the chat widget to Carl through Resend.
// Environment (Vercel project settings): RESEND_API_KEY (required), LEAD_TO, LEAD_FROM, ALLOWED_ORIGINS (optional).
// Nothing is stored: the details only travel in the email.
//
// Request:  { email: string, project: string, budget: string, website?: string }   ("website" is a honeypot, leave empty)
// Success:  200 { ok: true }
// Failure:  4xx/5xx { error: { code: string, message: string } }

const ENDPOINT = "https://api.resend.com/emails";
const LEAD_TO = process.env.LEAD_TO || "carlmanahan134@gmail.com";
// Resend's shared test sender only delivers to the Resend account owner's own address, which is enough for one inbox.
const LEAD_FROM = process.env.LEAD_FROM || "Portfolio Leads <onboarding@resend.dev>";

export const BUDGETS = ["Under $2,000", "$2,000 - $5,000", "$5,000 - $10,000", "$10,000+", "Not sure yet"];
const MAX_EMAIL = 254;
const MAX_PROJECT = 1500;
const MIN_PROJECT = 10;
const MAX_BODY_BYTES = 8_000;
const UPSTREAM_TIMEOUT_MS = 15_000;

// Per-instance, best-effort limiter (serverless instances do not share memory); the honeypot and Resend's own limits back it up.
const WINDOW_MS = 10 * 60_000;
const MAX_REQUESTS_PER_WINDOW = 5;
const hits = new Map();

const ALLOWED_ORIGINS = new Set(
  (process.env.ALLOWED_ORIGINS || "https://carlkelvinmanahan.com,https://www.carlkelvinmanahan.com")
    .split(",")
    .map((origin) => origin.trim())
    .filter(Boolean),
);

const fail = (res, status, code, message) => res.status(status).json({ error: { code, message } });
const clientIp = (req) => String(req.headers["x-forwarded-for"] || "").split(",")[0].trim() || req.socket?.remoteAddress || "unknown";

const rateLimited = (ip, now = Date.now()) => {
  const recent = (hits.get(ip) || []).filter((t) => now - t < WINDOW_MS);
  if (recent.length >= MAX_REQUESTS_PER_WINDOW) {
    hits.set(ip, recent);
    return true;
  }
  recent.push(now);
  hits.set(ip, recent);
  if (hits.size > 5_000) {
    for (const [key, times] of hits) if (!times.some((t) => now - t < WINDOW_MS)) hits.delete(key);
  }
  return false;
};

const stripControl = (text) => text.replace(/[\u0000-\u0008\u000b\u000c\u000e-\u001f\u007f]/g, "");

// Returns { email, project, budget } or null when the body is not a valid enquiry.
export const parseLead = (body) => {
  if (!body || typeof body !== "object") return null;
  const { email, project, budget } = body;
  if (typeof email !== "string" || typeof project !== "string" || typeof budget !== "string") return null;
  const cleanEmail = stripControl(email).trim();
  const cleanProject = stripControl(project).trim();
  if (cleanEmail.length > MAX_EMAIL || !/^[^\s@<>"',;]+@[^\s@<>"',;]+\.[^\s@<>"',;]{2,}$/.test(cleanEmail)) return null;
  if (cleanProject.length < MIN_PROJECT || cleanProject.length > MAX_PROJECT) return null;
  if (!BUDGETS.includes(budget)) return null;
  return { email: cleanEmail, project: cleanProject, budget };
};

export default async function handler(req, res) {
  res.setHeader("Cache-Control", "no-store");

  if (req.method !== "POST") {
    res.setHeader("Allow", "POST");
    return fail(res, 405, "METHOD_NOT_ALLOWED", "Use POST.");
  }

  const origin = req.headers.origin;
  if (origin && !ALLOWED_ORIGINS.has(origin) && !/^http:\/\/(localhost|127\.0\.0\.1)(:\d+)?$/.test(origin)) {
    return fail(res, 403, "FORBIDDEN_ORIGIN", "This origin is not allowed.");
  }

  if (Number(req.headers["content-length"] || 0) > MAX_BODY_BYTES) {
    return fail(res, 413, "PAYLOAD_TOO_LARGE", "Message is too long.");
  }

  // Bots fill every field; pretend it worked so they learn nothing.
  if (req.body && typeof req.body === "object" && typeof req.body.website === "string" && req.body.website.trim()) {
    return res.status(200).json({ ok: true });
  }

  const lead = parseLead(req.body);
  if (!lead) return fail(res, 422, "VALIDATION_ERROR", "Enter a valid email, a short description of your project, and a budget range.");

  const apiKey = process.env.RESEND_API_KEY;
  if (!apiKey) {
    console.error("lead: RESEND_API_KEY is not set");
    return fail(res, 503, "NOT_CONFIGURED", "Sending is unavailable right now.");
  }

  if (rateLimited(clientIp(req))) {
    res.setHeader("Retry-After", String(Math.ceil(WINDOW_MS / 1000)));
    return fail(res, 429, "RATE_LIMITED", "Too many requests. Please try again later.");
  }

  try {
    const upstream = await fetch(ENDPOINT, {
      method: "POST",
      headers: { "Content-Type": "application/json", Authorization: `Bearer ${apiKey}` },
      signal: AbortSignal.timeout(UPSTREAM_TIMEOUT_MS),
      body: JSON.stringify({
        from: LEAD_FROM,
        to: [LEAD_TO],
        reply_to: lead.email,
        // Plain text only: the visitor's words are never rendered as HTML.
        subject: `New project enquiry (${lead.budget})`,
        text: `New enquiry from the portfolio chat\n\nEmail: ${lead.email}\nBudget: ${lead.budget}\n\nProject:\n${lead.project}\n`,
      }),
    });
    if (!upstream.ok) {
      console.error(`lead: Resend responded ${upstream.status}`);
      return fail(res, 502, "UPSTREAM_ERROR", "Could not send right now.");
    }
    return res.status(200).json({ ok: true });
  } catch (error) {
    console.error(`lead: request failed (${error?.name || "Error"})`);
    return fail(res, 502, "UPSTREAM_ERROR", "Could not send right now.");
  }
}
