// Run with: node --test scripts/chat.test.mjs
import assert from "node:assert/strict";
import { afterEach, beforeEach, describe, it } from "node:test";

process.env.GEMINI_API_KEY = "test-key";
const { default: handler, parseMessages } = await import("../api/chat.js");

const makeRes = () => {
  const res = { headers: {}, statusCode: 200, body: undefined };
  res.setHeader = (k, v) => void (res.headers[k] = v);
  res.status = (code) => ((res.statusCode = code), res);
  res.json = (body) => ((res.body = body), res);
  return res;
};
const makeReq = (over = {}) => ({
  method: "POST",
  headers: { origin: "https://carlkelvinmanahan.com", "x-forwarded-for": `10.0.0.${Math.floor(Math.random() * 250)}` },
  body: { messages: [{ role: "user", text: "How much is an MVP?" }] },
  socket: {},
  ...over,
});

const realFetch = globalThis.fetch;
let calls;
beforeEach(() => {
  calls = [];
  globalThis.fetch = async (url, init) => {
    calls.push({ url, init });
    return { ok: true, status: 200, json: async () => ({ candidates: [{ content: { parts: [{ text: "From $4,900." }] } }] }) };
  };
});
afterEach(() => (globalThis.fetch = realFetch));

describe("parseMessages", () => {
  it("accepts a normal conversation", () => {
    const out = parseMessages({ messages: [{ role: "user", text: "hi" }, { role: "assistant", text: "hello" }, { role: "user", text: "price?" }] });
    assert.equal(out.length, 3);
  });
  it("rejects bad shapes, roles, empty and oversized text", () => {
    assert.equal(parseMessages(null), null);
    assert.equal(parseMessages({ messages: [] }), null);
    assert.equal(parseMessages({ messages: [{ role: "system", text: "x" }] }), null);
    assert.equal(parseMessages({ messages: [{ role: "user", text: "   " }] }), null);
    assert.equal(parseMessages({ messages: [{ role: "user", text: "a".repeat(501) }] }), null);
    assert.equal(parseMessages({ messages: [{ role: "user", text: 5 }] }), null);
  });
  it("must end with a user message and start with one", () => {
    assert.equal(parseMessages({ messages: [{ role: "user", text: "a" }, { role: "assistant", text: "b" }] }), null);
    const out = parseMessages({ messages: [{ role: "assistant", text: "b" }, { role: "user", text: "a" }] });
    assert.deepEqual(out, [{ role: "user", text: "a" }]);
  });
  it("keeps only the latest 12 turns", () => {
    const many = Array.from({ length: 30 }, (_, i) => ({ role: i % 2 ? "assistant" : "user", text: `m${i}` }));
    many.push({ role: "user", text: "last" });
    assert.ok(parseMessages({ messages: many }).length <= 12);
  });
});

describe("handler", () => {
  it("rejects non-POST", async () => {
    const res = makeRes();
    await handler(makeReq({ method: "GET" }), res);
    assert.equal(res.statusCode, 405);
  });
  it("rejects foreign origins", async () => {
    const res = makeRes();
    await handler(makeReq({ headers: { origin: "https://evil.example" } }), res);
    assert.equal(res.statusCode, 403);
    assert.equal(calls.length, 0);
  });
  it("returns 422 for invalid bodies without calling Gemini", async () => {
    const res = makeRes();
    await handler(makeReq({ body: { messages: "nope" } }), res);
    assert.equal(res.statusCode, 422);
    assert.equal(res.body.error.code, "VALIDATION_ERROR");
    assert.equal(calls.length, 0);
  });
  it("returns the reply and sends the key in a header, never in the URL", async () => {
    const res = makeRes();
    await handler(makeReq(), res);
    assert.equal(res.statusCode, 200);
    assert.deepEqual(res.body, { reply: "From $4,900." });
    assert.ok(!calls[0].url.includes("test-key"));
    assert.equal(calls[0].init.headers["x-goog-api-key"], "test-key");
    const sent = JSON.parse(calls[0].init.body);
    assert.equal(sent.contents[0].role, "user");
    assert.ok(sent.systemInstruction.parts[0].text.includes("Carl Kelvin Manahan"));
  });
  it("hides upstream failures behind a generic error", async () => {
    globalThis.fetch = async () => ({ ok: false, status: 500, text: async () => "secret internal detail" });
    const res = makeRes();
    await handler(makeReq(), res);
    assert.equal(res.statusCode, 502);
    assert.ok(!JSON.stringify(res.body).includes("secret"));
  });
  it("handles network errors and empty replies", async () => {
    globalThis.fetch = async () => { throw new Error("boom"); };
    let res = makeRes();
    await handler(makeReq(), res);
    assert.equal(res.statusCode, 502);
    globalThis.fetch = async () => ({ ok: true, status: 200, json: async () => ({ candidates: [] }) });
    res = makeRes();
    await handler(makeReq(), res);
    assert.equal(res.body.error.code, "EMPTY_REPLY");
  });
  it("rate limits one IP", async () => {
    const headers = { origin: "https://carlkelvinmanahan.com", "x-forwarded-for": "203.0.113.9" };
    let last;
    for (let i = 0; i < 21; i++) {
      last = makeRes();
      await handler(makeReq({ headers }), last);
    }
    assert.equal(last.statusCode, 429);
    assert.ok(last.headers["Retry-After"]);
  });
});
