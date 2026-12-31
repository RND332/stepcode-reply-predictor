import test from "node:test";
import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import { createServer } from "node:http";
import { once } from "node:events";
import { installSentinel, createCaptureCoordinator } from "../src/capture.ts";
import { isPlainObject } from "../src/types.ts";
import { assistant, fakeHost, provenance } from "./fake-host.ts";
import { mainBody } from "./harness.ts";

test("sentinel preserves main JSON bytes, identity, and raw loopback wire bytes without a marker", async () => {
  const original = structuredClone(mainBody);
  const baseline = JSON.stringify(original);
  let observed: string | undefined;
  assert.equal(installSentinel(original, (body) => { observed = body.text; }), true);
  assert.equal(JSON.stringify(original), baseline);
  const toJSON: unknown = Reflect.get(original, "toJSON");
  assert(typeof toJSON === "function");
  assert.equal(toJSON.call(original), original);
  assert.deepEqual(Object.getOwnPropertyDescriptor(original, "toJSON"), { value: Reflect.get(original, "toJSON"), enumerable: false, configurable: true, writable: false });
  assert.equal(createHash("sha256").update(baseline).digest("hex"), createHash("sha256").update(observed!).digest("hex"));
  let wire = "";
  const server = createServer(async (request, response) => {
    const chunks: Buffer[] = [];
    for await (const chunk of request) chunks.push(Buffer.from(chunk));
    wire = Buffer.concat(chunks).toString("utf8");
    response.end("{}");
  });
  server.listen(0, "127.0.0.1");
  await once(server, "listening");
  try {
    const address = server.address();
    assert(address && typeof address === "object");
    await fetch(`http://127.0.0.1:${address.port}/`, { method: "POST", body: JSON.stringify(original) });
    assert.equal(wire, baseline);
    assert.equal(JSON.stringify(JSON.parse(wire)).includes("reply_predictor"), false);
    assert.equal(JSON.stringify(JSON.parse(wire)).includes("sentinel"), false);
  } finally { server.close(); await once(server, "close"); }
});

test("identical reserialization passes and distinct serialization poisons capture", () => {
  const capture = createCaptureCoordinator();
  const host = fakeHost();
  capture.startRun(host.ctx);
  const body = structuredClone(mainBody);
  capture.observeRequest(body, host.ctx);
  assert.equal(JSON.stringify(body), JSON.stringify(mainBody));
  assert.equal(JSON.stringify(body), JSON.stringify(mainBody));
  body.extra = 1;
  assert.equal(JSON.stringify(body).includes('"extra":1'), true);
  assert.deepEqual(capture.settle({}, host.ctx), { kind: "skip", code: "ambiguous_payload_capture" });
});

test("invalid payload table fails closed without breaking main serialization", () => {
  const cycle: Record<string, unknown> = {}; cycle.self = cycle;
  class Instance { value = 1; }
  const sparse = new Array(2);
  const accessor = Object.defineProperty({}, "value", { enumerable: true, get() { throw new Error("secret"); } });
  const symbol = { [Symbol("secret")]: 1 };
  const rootToJSON = { toJSON: () => ({}) };
  const nestedToJSON = { child: { toJSON: () => ({}) } };
  const hiddenFunction = Object.defineProperty({ a: 1 }, "hidden", { value: () => 1, enumerable: false });
  const hiddenUndefined = Object.defineProperty({ a: 1 }, "hidden", { value: undefined, enumerable: false });
  const invalid: unknown[] = [Object.freeze({ a: 1 }), Object.preventExtensions({ a: 1 }), accessor, { fn() {} }, { big: 1n }, { nan: NaN }, { inf: Infinity }, cycle, sparse, new Date(), new Map(), new Instance(), symbol, rootToJSON, nestedToJSON, hiddenFunction, hiddenUndefined];
  for (const value of invalid) {
    assert.equal(installSentinel(value, () => assert.fail("must not observe")), false);
    let baseline: string | undefined;
    try { baseline = JSON.stringify(value); } catch {}
    assert.equal(installSentinel(value, () => {}), false);
    let after: string | undefined;
    try { after = JSON.stringify(value); } catch {}
    assert.equal(after, baseline);
  }
});

test("enumerable undefined object fields follow JSON omission without changing bytes", () => {
  const payload = { keep: 1, prompt_cache_key: undefined, prompt_cache_retention: undefined };
  const baseline = JSON.stringify(payload);
  let observed: string | undefined;
  assert.equal(installSentinel(payload, (body) => { observed = body.text; }), true);
  assert.equal(JSON.stringify(payload), baseline);
  assert.equal(observed, baseline);
  assert.deepEqual(JSON.parse(observed!), { keep: 1 });
});

test("ordinary replacement semantics drop capture and early serialization is a documented limitation", async () => {
  const host = fakeHost();
  const capture = createCaptureCoordinator();
  capture.startRun(host.ctx);
  const original = structuredClone(mainBody);
  const replacement = { ...structuredClone(mainBody), replaced: true };
  capture.observeRequest(original, host.ctx);
  void JSON.stringify(replacement);
  assert.equal(original === replacement, false);
  assert.deepEqual(capture.settle({}, host.ctx), { kind: "skip", code: "no_payload_capture" });
});

test("early serialization followed by replacement remains the documented public-API limitation", () => {
  const host = fakeHost();
  const capture = createCaptureCoordinator();
  capture.startRun(host.ctx);
  const original = structuredClone(mainBody);
  capture.observeRequest(original, host.ctx);
  void JSON.stringify(original);
  const replacement = { ...structuredClone(mainBody), replaced: true };
  void JSON.stringify(replacement);
  const message = assistant();
  capture.messageStarted(message);
  capture.messageEnded(message);
  const id = host.persist(message);
  capture.usageRecorded(id, provenance(), host.ctx);
  assert.equal(capture.settle({}, host.ctx).kind, "ready");
});

test("sequential and overlapping ledger behavior uses ordered dispatch facts and no active record", () => {
  const host = fakeHost();
  const capture = createCaptureCoordinator();
  capture.startRun(host.ctx);
  const first = structuredClone(mainBody);
  const second = structuredClone(mainBody);
  capture.observeRequest(first, host.ctx);
  capture.observeRequest(second, host.ctx);
  void JSON.stringify(first); void JSON.stringify(second);
  assert.deepEqual(capture.settle({}, host.ctx), { kind: "skip", code: "ambiguous_payload_capture" });

  const sequentialHost = fakeHost();
  const sequential = createCaptureCoordinator();
  sequential.startRun(sequentialHost.ctx);
  const firstBody = structuredClone(mainBody);
  sequential.observeRequest(firstBody, sequentialHost.ctx);
  void JSON.stringify(firstBody);
  const toolMessage = {
    ...assistant("Working"),
    stopReason: "toolUse",
    content: [{ type: "text", text: "Working" }, { type: "toolCall", id: "tool-1", name: "read", arguments: {} }],
  };
  sequential.messageStarted(toolMessage);
  sequential.messageEnded(toolMessage);
  const firstEntry = sequentialHost.persist(toolMessage, "entry-0");
  sequential.usageRecorded(firstEntry, provenance("synthetic-session", null), sequentialHost.ctx);

  const finalBody = structuredClone(mainBody);
  finalBody.provider_extra = { final: true };
  sequential.observeRequest(finalBody, sequentialHost.ctx);
  void JSON.stringify(finalBody);
  const finalMessage = assistant("Done");
  sequential.messageStarted(finalMessage);
  sequential.messageEnded(finalMessage);
  const finalEntry = sequentialHost.persist(finalMessage, "entry-1");
  sequential.usageRecorded(finalEntry, provenance("synthetic-session", firstEntry), sequentialHost.ctx);
  const settlement = sequential.settle({}, sequentialHost.ctx);
  assert.equal(settlement.kind, "ready");
  if (settlement.kind === "ready") assert.deepEqual(settlement.turn.body.value.provider_extra, { final: true });
});

test("persisted entry validation rejects wrong fields, provenance, cache values, and non-leaf finals", () => {
  const mutations: ((entry: Record<string, unknown>, p: Record<string, unknown>) => void)[] = [
    (e) => { e.type = "custom"; }, (e) => { Reflect.set(e.message as object, "role", "user"); },
    (e) => { Reflect.set(e.message as object, "timestamp", 999); }, (e) => { Reflect.set(e.message as object, "api", "other"); },
    (e) => { Reflect.set(e.message as object, "provider", "other"); }, (e) => { Reflect.set(e.message as object, "model", "other"); },
    (e) => { Reflect.set(e.message as object, "stopReason", "length"); }, (e) => { Reflect.set(e.message as object, "incomplete", "empty"); },
    (e) => { Reflect.set(e.message as object, "errorMessage", "secret"); }, (e) => { Reflect.set(e.message as object, "diagnostics", []); },
    (e) => { Reflect.set(e.message as object, "deferred", {}); }, (e) => { Reflect.set(e.message as object, "content", [{ type: "toolCall", id: "x" }]); },
    (_e, p) => { p.requestId = ""; }, (_e, p) => { p.sessionId = "other"; }, (_e, p) => { p.sourceLeafId = "other"; },
    (_e, p) => { p.api = "other"; }, (_e, p) => { p.requestedProvider = "other"; }, (_e, p) => { p.requestedModel = "other"; },
    (_e, p) => { p.reasoningAtDispatch = "high"; },
    (_e, p) => { p.outcome = "http_error"; }, (_e, p) => { p.statusCode = 500; },
  ];
  for (const mutate of mutations) {
    const host = fakeHost(); const capture = createCaptureCoordinator(); capture.startRun(host.ctx);
    const body = structuredClone(mainBody); capture.observeRequest(body, host.ctx); void JSON.stringify(body);
    const message = assistant(); capture.messageStarted(message); capture.messageEnded(message);
    const id = host.persist(message); const stored = host.entries.get(id); assert(stored && typeof stored === "object"); host.entries.set(id, { ...stored, message: structuredClone(message) }); const entry = host.entries.get(id);
    assert(isPlainObject(entry));
    const p = provenance(); mutate(entry, p); capture.usageRecorded(id, p, host.ctx);
    assert.equal(capture.settle({}, host.ctx).kind, "skip");
  }
  for (const cacheRead of [0, -1, 1.5, "7", Number.MAX_SAFE_INTEGER + 1]) {
    const host = fakeHost(); const capture = createCaptureCoordinator(); capture.startRun(host.ctx);
    const body = structuredClone(mainBody); capture.observeRequest(body, host.ctx); void JSON.stringify(body);
    const message = assistant(); message.usage.cacheRead = 7;
    capture.messageStarted(message); capture.messageEnded(message); const id = host.persist(message); const persisted = host.entries.get(id); assert(persisted && typeof persisted === "object" && "message" in persisted); Reflect.set(persisted.message as object, "usage", { ...message.usage, cacheRead }); capture.usageRecorded(id, provenance(), host.ctx);
    assert.equal(capture.settle({}, host.ctx).kind, "skip");
  }
});

test("event ambiguity table and clean settlement fail closed", () => {
  const cases = ["duplicate_start", "duplicate_end", "duplicate_usage", "out_of_order_usage", "missing_usage", "wrong_identity", "missing_serialization"] as const;
  for (const scenario of cases) {
    const host = fakeHost(); const capture = createCaptureCoordinator(); capture.startRun(host.ctx);
    const body = structuredClone(mainBody); capture.observeRequest(body, host.ctx);
    if (scenario !== "missing_serialization") void JSON.stringify(body);
    const message = assistant(); capture.messageStarted(message);
    if (scenario === "duplicate_start") capture.messageStarted(message);
    capture.messageEnded(message);
    if (scenario === "duplicate_end") capture.messageEnded(message);
    if (scenario === "wrong_identity") { capture.messageEnded({ ...message, timestamp: 9999 }); assert.equal(capture.settle({}, host.ctx).kind, "skip"); continue; }
    if (scenario === "out_of_order_usage") capture.usageRecorded("missing", provenance(), host.ctx);
    const id = host.persist(message);
    if (scenario !== "out_of_order_usage" && scenario !== "missing_usage") capture.usageRecorded(id, provenance(), host.ctx);
    if (scenario === "duplicate_usage") capture.usageRecorded(id, provenance(), host.ctx);
    assert.equal(capture.settle({}, host.ctx).kind, "skip", scenario);
  }
  for (const event of [{ failure: "secret" }, { aborted: true }]) {
    const host = fakeHost(); host.state.idle = false;
    assert.equal(createCaptureCoordinator().settle(event, host.ctx).kind, "skip");
  }
});

test("settlement anchors to the post-usage branch including host trace entries", () => {
  const host = fakeHost();
  const capture = createCaptureCoordinator();
  capture.startRun(host.ctx);
  const body = structuredClone(mainBody);
  capture.observeRequest(body, host.ctx);
  void JSON.stringify(body);
  const message = assistant();
  capture.messageStarted(message);
  capture.messageEnded(message);
  const entryId = host.persist(message);
  host.state.leaf = "thinking-timing";
  host.state.branch.push({ id: "thinking-timing", type: "step.thinking_timing" });
  host.state.leaf = "usage-provenance";
  host.state.branch.push({ id: "usage-provenance", type: "step.usage_provenance" });
  capture.usageRecorded(entryId, provenance(), host.ctx);
  assert.equal(capture.settle({}, host.ctx).kind, "ready");
  host.state.leaf = "turn-end";
  host.state.branch.push({ id: "turn-end", type: "step.turn" });
  assert.equal(capture.settle({}, host.ctx).kind, "ready");
  host.state.leaf = "later-entry";
  host.state.branch.push({ id: "later-entry", type: "message" });
  assert.deepEqual(capture.settle({}, host.ctx), { kind: "skip", code: "not_clean" });
});
