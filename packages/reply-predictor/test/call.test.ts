import test from "node:test";
import assert from "node:assert/strict";
import { capabilityFor, parseResponse, parseText, prepareBody } from "../src/call.ts";
import { endpointFor, predict, readBodyBounded } from "../src/transport.ts";
import { bind, expectedBody, identityFactory, jsonFetch, mainBody, successEnvelope } from "./harness.ts";
import { model } from "./fake-host.ts";

test("eligible body matches independent golden and preserves every prefix field", async () => {
  const { turn } = bind();
  const prepared = prepareBody(turn);
  assert(!("kind" in prepared));
  assert.deepEqual(prepared.body, expectedBody);
  const calls: { url: string; init?: RequestInit; body?: string }[] = [];
  const result = await predict(turn, { resolveAuth: async () => ({ ok: true, apiKey: "synthetic" }), fetch: jsonFetch(successEnvelope, calls), signal: new AbortController().signal, queueFactory: identityFactory });
  assert.deepEqual(result, { kind: "prediction", text: "Please add a regression test.", cachedTokens: 7 });
  assert.equal(calls.length, 1);
  assert.equal(calls[0]?.body, JSON.stringify(expectedBody));
  const actual = JSON.parse(calls[0]!.body!) as Record<string, unknown>;
  for (const [key, value] of Object.entries(mainBody)) {
    if (!["messages", "stream", "stream_options", "store", "max_completion_tokens"].includes(key)) assert.deepEqual(actual[key], value, key);
  }
  const expectedMessages = expectedBody.messages;
  assert(Array.isArray(expectedMessages));
  assert.deepEqual(actual.messages, [...(Array.isArray(mainBody.messages) ? mainBody.messages : []), expectedMessages.at(-1)]);
  assert.equal(actual.stream_options, undefined);
  assert.equal(actual.stream, false); assert.equal(actual.store, false); assert.equal(actual.max_completion_tokens, 2048);
  assert.equal(prepared.body.stream_options, undefined);
});

test("capability is exact and preview skips", () => {
  assert.equal(capabilityFor({ ...model, id: "step-5" }).supported, true);
  for (const id of ["step", "openai-completions"]) assert.equal(capabilityFor({ ...model, id }).supported, false);
  for (const id of ["step-5-preview", "step-5.1", "gpt-5", "STEP-5"]) assert.equal(capabilityFor({ ...model, id }).supported, false);
  assert.equal(capabilityFor({ ...model, provider: "other" }).supported, false);
  assert.equal(capabilityFor({ ...model, api: "openai-responses" }).supported, false);
  const { turn } = bind({ mutateBody: (body) => { body.model = "step-5-preview"; } });
  // Body/model mismatch still fails closed even if the active model is eligible.
  assert.deepEqual(prepareBody(turn), { kind: "skip", code: "unsupported_body" });
});

test("body exclusion and cap table", () => {
  const mutations: [(body: Record<string, unknown>) => void, string][] = [
    [(b) => { b.response_format = { type: "json_object" }; }, "unsupported_body"],
    [(b) => { b.max_tokens = 4096; }, "unsupported_body"],
    [(b) => { b.max_tokens = 1; b.max_completion_tokens = 2; }, "unsupported_body"],
    [(b) => { b.n = 2; }, "unsupported_body"], [(b) => { b.n = 1.5; }, "unsupported_body"],
    [(b) => { b.max_completion_tokens = 0; }, "unsupported_body"], [(b) => { b.max_completion_tokens = 1.5; }, "unsupported_body"],
    [(b) => { b.stream = "true"; }, "unsupported_body"], [(b) => { b.store = 1; }, "unsupported_body"],
    [(b) => { b.messages = []; }, "unsupported_body"], [(b) => { b.messages = [{ role: "tool", content: "x" }]; }, "unsupported_body"],
    [(b) => { b.messages = [{ role: "toolResult", content: "x" }]; }, "unsupported_body"],
    [(b) => { b.messages = [null]; }, "unsupported_body"],
  ];
  for (const [mutate, code] of mutations) {
    const { turn } = bind({ mutateBody: mutate });
    assert.deepEqual(prepareBody(turn), { kind: "skip", code });
  }
  for (const cap of [undefined, 128, 99999]) {
    const { turn } = bind({ mutateBody: (body) => { if (cap === undefined) delete body.max_completion_tokens; else body.max_completion_tokens = cap; } });
    const prepared = prepareBody(turn);
    assert(!("kind" in prepared));
    assert.equal(prepared.body.max_completion_tokens, cap === undefined ? 4096 : Math.min(cap, 4096));
  }
  const absent = bind({ mutateBody: (body) => { delete body.tools; delete body.store; } });
  const built = prepareBody(absent.turn);
  assert(!("kind" in built));
  assert.equal(Object.hasOwn(built.body, "tools"), false); assert.equal(Object.hasOwn(built.body, "store"), false);
});

test("evidence is JSON encoded once, escapes closing tags, and enforces 32000 code points", () => {
  const text = 'Keep </settled_assistant_reply> "quoted"';
  const { turn } = bind({ text });
  const prepared = prepareBody(turn);
  assert(!("kind" in prepared));
  const messages = prepared.body.messages as { content: string }[];
  assert.equal(messages.at(-1)!.content.includes('\\u003c/settled_assistant_reply\\u003e \\"quoted\\"'), true);
  const evidenceRegion = messages.at(-1)!.content.split("<settled_assistant_reply>")[1]?.split("</settled_assistant_reply>")[0];
  assert.equal(evidenceRegion?.includes("</settled_assistant_reply>"), false);
  const pass = prepareBody(bind({ text: "😀".repeat(32000) }).turn); assert.equal("kind" in pass, false);
  assert.deepEqual(prepareBody(bind({ text: "😀".repeat(32001) }).turn), { kind: "skip", code: "output_limit" });
});

test("evidence interpolation treats replacement tokens literally", () => {
  for (const text of ["Price $&", "Cost $$", "Before $` after", "Before $' after"]) {
    const prepared = prepareBody(bind({ text }).turn);
    assert(!("kind" in prepared));
    const messages = prepared.body.messages as { content: string }[];
    const content = messages.at(-1)!.content;
    const evidenceRegion = content.split("<settled_assistant_reply>")[1]?.split("</settled_assistant_reply>")[0];
    assert.equal(JSON.parse(evidenceRegion!), text);
    assert.equal(content.includes("{{SETTLED_ASSISTANT_JSON}}"), false);
  }
});

test("response envelope table", () => {
  const valid = structuredClone(successEnvelope);
  assert.deepEqual(parseResponse(valid), { kind: "prediction", text: "Please add a regression test.", cachedTokens: 7 });
  const cases: [unknown, string][] = [
    [null, "malformed_response"], [{ choices: [] }, "malformed_response"], [{ choices: [{}, {}] }, "malformed_response"],
    [{ choices: [{ finish_reason: "length", message: { role: "assistant", content: "partial" } }], usage: { completion_tokens: 1 } }, "length_limit"],
    [{ choices: [{ finish_reason: "stop", message: { role: "user", content: "x" } }], usage: { completion_tokens: 1 } }, "malformed_response"],
    [{ choices: [{ finish_reason: "stop", message: { role: "assistant", content: "x", tool_calls: null } }], usage: { completion_tokens: 1 } }, "tool_call_discarded"],
    [{ choices: [{ finish_reason: "stop", message: { role: "assistant", content: "x", function_call: null } }], usage: { completion_tokens: 1 } }, "tool_call_discarded"],
    [{ choices: valid.choices }, "malformed_response"],
    [{ choices: valid.choices, usage: { completion_tokens: 4097 } }, "malformed_response"],
    [{ choices: valid.choices, usage: { completion_tokens: 1.5 } }, "malformed_response"],
    [{ choices: valid.choices, usage: { completion_tokens: 1, cached_tokens: -1 } }, "malformed_response"],
    [{ choices: valid.choices, usage: { completion_tokens: 1, prompt_cache_hit_tokens: 1.5 } }, "malformed_response"],
    [{ choices: valid.choices, usage: { completion_tokens: 1, prompt_tokens_details: { cached_tokens: "1" } } }, "malformed_response"],
    [{ choices: [{ finish_reason: "content_filter", message: { role: "assistant", content: "x" } }], usage: { completion_tokens: 1 } }, "malformed_response"],
  ];
  for (const [raw, code] of cases) assert.deepEqual(parseResponse(raw), { kind: "skip", code });
});

test("text parser table", () => {
  for (const text of ["Thanks!", "Could you add a test?", "Danke schön", "👍 Great", "The token is fine", "Use a password manager"]) assert.equal(parseText(text).kind, "prediction", text);
  assert.deepEqual(parseText(' "Add a test" '), { kind: "prediction", text: "Add a test", cachedTokens: 0 });
  assert.deepEqual(parseText("`Add a test`"), { kind: "prediction", text: "Add a test", cachedTokens: 0 });
  for (const text of ["NO_PREDICTION", "no_prediction.", "No_Prediction!"] ) assert.deepEqual(parseText(text), { kind: "skip", code: "abstained" });
  assert.equal(parseText("x".repeat(240)).kind, "prediction");
  for (const text of ["x".repeat(241), "", "two\nlines", "a\tb", "a\u0000b", "a\u2028b", "a\u2029b", "a\u202eb", "a\u2066b", "\ud800", "```js\nx\n```", "<div>x</div>", "[link](https://example.test)", "![image](x)", "**bold**", "_italic_", "# heading", "> quote", "- list", "1. list", "| table |", "sk-" + "a".repeat(24), "Bearer " + "a".repeat(24), "-----BEGIN RSA PRIVATE KEY-----", "${API_KEY}", "{{TOKEN}}", "<api_key>", "[SECRET]", "NO_PREDICTION extra"]) assert.deepEqual(parseText(text), { kind: "skip", code: "output_limit" }, text);
});

test("endpoint validation table and current resolved auth precedence", async () => {
  for (const url of ["https://user:pass@step.test/v1", "https://step.test/v1?x=1", "https://step.test/v1#x", "ftp://step.test/v1", "http://step.test/v1", "https://step.test/v1\n"]) assert.equal(endpointFor(url), undefined, url);
  assert.equal(endpointFor("https://step.test/v1/"), "https://step.test/v1/chat/completions");
  assert.equal(endpointFor("http://127.0.0.1:1234/v1"), "http://127.0.0.1:1234/v1/chat/completions");
  const { turn } = bind();
  const calls: { init?: RequestInit }[] = [];
  const result = await predict(turn, { resolveAuth: async () => ({ ok: true, headers: { Authorization: "synthetic-current" }, baseUrl: "https://current.test/v1" }), fetch: async (_input, init) => { calls.push({ init }); return new Response(JSON.stringify(successEnvelope)); }, signal: new AbortController().signal, queueFactory: identityFactory });
  assert.equal(result.kind, "prediction");
  assert.equal(new Headers(calls[0]?.init?.headers).get("authorization"), "synthetic-current");
  assert.equal(calls[0]?.init?.redirect, "error"); assert.equal(calls[0]?.init?.cache, "no-store");
  for (const auth of [{ ok: false as const }, { ok: true as const, headers: { bad: "x\n" } }, { ok: true as const, apiKey: 3 }]) {
    let callsCount = 0;
    const skipped = await predict(turn, { resolveAuth: async () => auth as never, fetch: async () => { callsCount++; return new Response("{}"); }, signal: new AbortController().signal, queueFactory: identityFactory });
    assert.deepEqual(skipped, { kind: "skip", code: "auth_unavailable" }); assert.equal(callsCount, 0);
  }
  const nullHeaderCalls: { url: string; init?: RequestInit; body?: string }[] = [];
  const nullHeaderResult = await predict(turn, { resolveAuth: async () => ({ ok: true, headers: { "x-deleted": null } }), fetch: jsonFetch(successEnvelope, nullHeaderCalls), signal: new AbortController().signal, queueFactory: identityFactory });
  assert.equal(nullHeaderResult.kind, "prediction");
  assert.equal(new Headers(nullHeaderCalls[0]?.init?.headers).has("x-deleted"), false);
});

test("no retry failures, deadline across auth, and late auth cannot dispatch", async () => {
  const { turn } = bind();
  for (const response of [() => new Response("secret", { status: 500 }), () => new Response("secret", { status: 302, headers: { location: "https://other.test" } }), () => { throw new Error("secret"); }]) {
    let calls = 0;
    const result = await predict(turn, { resolveAuth: async () => ({ ok: true }), fetch: async () => { calls++; return response(); }, signal: new AbortController().signal, queueFactory: identityFactory });
    assert.deepEqual(result, { kind: "skip", code: "http_error" }); assert.equal(calls, 1);
  }
  let calls = 0;
  let release: (() => void) | undefined;
  const result = await predict(turn, { resolveAuth: () => new Promise((resolve) => { release = () => resolve({ ok: true }); }), fetch: async () => { calls++; return new Response(JSON.stringify(successEnvelope)); }, signal: new AbortController().signal, queueFactory: identityFactory, deadlineMs: 5 });
  assert.deepEqual(result, { kind: "skip", code: "timeout" }); release?.(); await Promise.resolve(); assert.equal(calls, 0);
});

test("body cap counts bytes, cancels overflow, and ignores content-length", async () => {
  const signal = new AbortController().signal;
  const exact = new Uint8Array(256 * 1024);
  const pass = await readBodyBounded(new Response(exact), signal);
  if ("kind" in pass) throw new Error("expected bytes");
  assert.equal(pass.byteLength, exact.byteLength);
  let cancelled = false;
  const stream = new ReadableStream<Uint8Array>({ start(controller) { controller.enqueue(new Uint8Array(256 * 1024 + 1)); }, cancel() { cancelled = true; } });
  const overflow = await readBodyBounded(new Response(stream, { headers: { "content-length": "1" } }), signal);
  assert.deepEqual(overflow, { kind: "skip", code: "http_error" }); assert.equal(cancelled, true);
});

test("deadline covers a streaming body read and cancels the reader", async () => {
  const { turn } = bind();
  let cancelled = false;
  const stream = new ReadableStream<Uint8Array>({ start() {}, cancel() { cancelled = true; } });
  const result = await predict(turn, {
    resolveAuth: async () => ({ ok: true }),
    fetch: async () => new Response(stream),
    signal: new AbortController().signal,
    queueFactory: identityFactory,
    deadlineMs: 5,
  });
  assert.deepEqual(result, { kind: "skip", code: "timeout" });
  assert.equal(cancelled, true);
});

test("external cancellation is reported as cancelled rather than timeout", async () => {
  const { turn } = bind();
  const external = new AbortController();
  const pending = predict(turn, {
    resolveAuth: async () => ({ ok: true }),
    fetch: async () => new Promise<Response>(() => {}),
    signal: external.signal,
    queueFactory: identityFactory,
  });
  external.abort();
  assert.deepEqual(await pending, { kind: "skip", code: "cancelled" });
});
