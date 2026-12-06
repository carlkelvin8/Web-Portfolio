// Run with: node --test scripts/lead.test.mjs
import assert from "node:assert/strict";
import { afterEach, beforeEach, describe, it } from "node:test";

process.env.RESEND_API_KEY = "re_test";
const { default: handler, parseLead, BUDGETS } = await import("../api/lead.js");

const makeRes = () => {
  const res = { headers: {}, statusCode: 200, body: undefined };
  res.setHeader = (k, v) => void (res.headers[k] = v);
  res.status = (code) => ((res.statusCode = code), res);
  res.json = (body) => ((res.body = body), res);
  return res;
};
const good = { email: "jane@example.com", project: "I need a booking app for my clinic.", budget: BUDGETS[1] };
const makeReq = (over = {}) => ({
  method: "POST",
  headers: { origin: "https://carlkelvinmanahan.com", "x-forwarded-for": `10.1.0.${Math.floor(Math.random() * 250)}` },
  body: { ...good },
  socket: {},
  ...over,
});

const realFetch = globalThis.fetch;
let calls;
beforeEach(() => {
  calls = [];
  globalThis.fetch = async (url, init) => (calls.push({ url, init }), { ok: true, status: 200, json: async () => ({ id: "1" }) });
});
afterEach(() => (globalThis.fetch = realFetch));

describe("parseLead", () => {
  it("accepts a valid enquiry", () => assert.deepEqual(parseLead(good), good));
  it("rejects bad emails", () => {
    for (const email of ["", "nope", "a@b", "a b@c.com", "a@b.com, c@d.com", "<x>@y.com", "x".repeat(250) + "@a.com"]) {
      assert.equal(parseLead({ ...good, email }), null, email);
    }
  });
  it("rejects short or oversized project text and unknown budgets", () => {
    assert.equal(parseLead({ ...good, project: "hi" }), null);
    assert.equal(parseLead({ ...good, project: "a".repeat(1501) }), null);
    assert.equal(parseLead({ ...good, budget: "$1" }), null);
    assert.equal(parseLead({ ...good, budget: 5 }), null);
    assert.equal(parseLead(null), null);
  });
});

describe("handler", () => {
  it("rejects non-POST and foreign origins", async () => {
    let res = makeRes();
    await handler(makeReq({ method: "GET" }), res);
    assert.equal(res.statusCode, 405);
    res = makeRes();
    await handler(makeReq({ headers: { origin: "https://evil.example" } }), res);
    assert.equal(res.statusCode, 403);
    assert.equal(calls.length, 0);
  });
  it("returns 422 for invalid input without calling Resend", async () => {
    const res = makeRes();
    await handler(makeReq({ body: { ...good, email: "nope" } }), res);
    assert.equal(res.statusCode, 422);
    assert.equal(calls.length, 0);
  });
  it("sends a plain-text email with reply_to and the key only in a header", async () => {
    const res = makeRes();
    await handler(makeReq(), res);
    assert.equal(res.statusCode, 200);
    assert.deepEqual(res.body, { ok: true });
    const sent = JSON.parse(calls[0].init.body);
    assert.equal(sent.reply_to, "jane@example.com");
    assert.ok(sent.text.includes("booking app"));
    assert.equal(sent.html, undefined);
    assert.ok(!calls[0].url.includes("re_test"));
    assert.equal(calls[0].init.headers.Authorization, "Bearer re_test");
  });
  it("keeps header-injection attempts out of the subject", async () => {
    const res = makeRes();
    await handler(makeReq({ body: { ...good, project: "line1\r\nBcc: evil@example.com and more text" } }), res);
    const sent = JSON.parse(calls[0].init.body);
    assert.ok(!/[\r\n]/.test(sent.subject));
  });
  it("silently accepts honeypot hits without sending", async () => {
    const res = makeRes();
    await handler(makeReq({ body: { ...good, website: "http://spam.example" } }), res);
    assert.equal(res.statusCode, 200);
    assert.equal(calls.length, 0);
  });
  it("hides upstream failures behind a generic error", async () => {
    globalThis.fetch = async () => ({ ok: false, status: 500, text: async () => "secret detail" });
    const res = makeRes();
    await handler(makeReq(), res);
    assert.equal(res.statusCode, 502);
    assert.ok(!JSON.stringify(res.body).includes("secret"));
  });
  it("returns 503 when Resend is not configured", async () => {
    const key = process.env.RESEND_API_KEY;
    delete process.env.RESEND_API_KEY;
    const res = makeRes();
    await handler(makeReq(), res);
    process.env.RESEND_API_KEY = key;
    assert.equal(res.statusCode, 503);
    assert.equal(res.body.error.code, "NOT_CONFIGURED");
  });
  it("rate limits one IP", async () => {
    const headers = { origin: "https://carlkelvinmanahan.com", "x-forwarded-for": "203.0.113.50" };
    let last;
    for (let i = 0; i < 6; i++) {
      last = makeRes();
      await handler(makeReq({ headers }), last);
    }
    assert.equal(last.statusCode, 429);
  });
});
