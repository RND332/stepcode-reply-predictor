import test from "node:test";
import assert from "node:assert/strict";
import { mkdtemp, mkdir, writeFile, rm } from "node:fs/promises";
import { join } from "node:path";
import { createController, type ControllerPorts } from "../src/controller.ts";
import { createSettingsStore } from "../src/settings.ts";
import { createOutcomeLog, readLogForTest } from "../src/log.ts";
import { controllerFixture } from "./controller-harness.ts";
import { identityFactory, mainBody, successEnvelope } from "./harness.ts";
import { fakeHost, provenance } from "./fake-host.ts";
import { fakeEditorBridge } from "./editor-fixture.ts";

const tempRoot = new URL("../.test-tmp/", import.meta.url).pathname;
async function tempDir() { await mkdir(tempRoot, { recursive: true }); return mkdtemp(join(tempRoot, "case-")); }

test("strict setting table and watcher refresh", async () => {
  const dir = await tempDir();
  try {
    const store = createSettingsStore(dir);
    for (const text of ["", "null", "[]", '"true"', "{}", '{"enabled":"true"}', '{"enabled":true,"extra":1}', '{"enabled":null}', "{"]) {
      await writeFile(join(dir, "reply-predictor.json"), text);
      assert.equal((await store.refresh()).enabled, false, text);
    }
    await writeFile(join(dir, "reply-predictor.json"), '{"enabled":true}');
    assert.equal((await store.refresh()).enabled, true);
    await store.start();
    await writeFile(join(dir, "reply-predictor.json"), '{"enabled":false}');
    for (let i = 0; i < 50 && store.snapshot().enabled; i++) await new Promise((resolve) => setTimeout(resolve, 2));
    assert.equal(store.snapshot().enabled, false);
    await store.stop();
  } finally { await rm(dir, { recursive: true, force: true }); }
});

test("watcher errors fall back to synchronous setting reads", async () => {
  const dir = await tempDir();
  try {
    await writeFile(join(dir, "reply-predictor.json"), '{"enabled":true}');
    let emitError: (() => void) | undefined;
    let closed = false;
    const watcher = {
      on(_event: "error", listener: () => void) { emitError = listener; },
      close() { closed = true; },
    };
    const store = createSettingsStore(dir, () => watcher);
    await store.start();
    assert.equal(store.isWatching(), true);
    await writeFile(join(dir, "reply-predictor.json"), '{"enabled":false}');
    assert.equal(store.snapshot().enabled, true);
    assert.doesNotThrow(() => emitError?.());
    assert.equal(store.isWatching(), false);
    assert.equal(closed, true);
    assert.equal(store.readNow().enabled, false);
    await store.stop();
  } finally { await rm(dir, { recursive: true, force: true }); }
});

test("settings startup observes a disable during the initial read", async () => {
  const dir = await tempDir();
  try {
    await writeFile(join(dir, "reply-predictor.json"), '{"enabled":true}');
    let notify: (() => void) | undefined;
    let resolveInitial: ((text: string) => void) | undefined;
    const initialRead = new Promise<string>((resolve) => { resolveInitial = resolve; });
    let reads = 0;
    const watcher = { on() {}, close() {} };
    const store = createSettingsStore(
      dir,
      (_path, listener) => { notify = listener; return watcher; },
      () => ++reads === 1 ? initialRead : Promise.resolve('{"enabled":false}'),
    );
    const starting = store.start();
    assert.equal(store.isWatching(), true);
    notify?.();
    resolveInitial?.('{"enabled":true}');
    await starting;
    assert.equal(store.snapshot().enabled, false);
    await store.stop();
  } finally { await rm(dir, { recursive: true, force: true }); }
});

test("overlapping settings refreshes cannot apply stale enabled state", async () => {
  const dir = await tempDir();
  try {
    await writeFile(join(dir, "reply-predictor.json"), '{"enabled":true}');
    let resolveOlder: ((text: string) => void) | undefined;
    let resolveNewer: ((text: string) => void) | undefined;
    const olderRead = new Promise<string>((resolve) => { resolveOlder = resolve; });
    const newerRead = new Promise<string>((resolve) => { resolveNewer = resolve; });
    let reads = 0;
    const store = createSettingsStore(dir, undefined, () => ++reads === 1 ? olderRead : newerRead);
    assert.equal(store.readNow().enabled, true);
    const older = store.refresh();
    const newer = store.refresh();
    resolveNewer?.('{"enabled":false}');
    await newer;
    resolveOlder?.('{"enabled":true}');
    await older;
    assert.equal(store.snapshot().enabled, false);
    await store.stop();
  } finally { await rm(dir, { recursive: true, force: true }); }
});

test("shutdown during session start cannot reinstall the editor", async () => {
  let releaseStart: (() => void) | undefined;
  const startGate = new Promise<void>((resolve) => { releaseStart = resolve; });
  const host = fakeHost();
  const editor = fakeEditorBridge();
  const settings: ControllerPorts["settings"] = {
    snapshot: () => ({ enabled: true, revision: 0 }),
    refresh: async () => ({ enabled: true, revision: 0 }),
    start: () => startGate,
    stop: async () => {},
    onChange: () => () => {},
    readNow: () => ({ enabled: true, revision: 0 }),
    isWatching: () => true,
  };
  const controller = createController({
    settings,
    editor: editor.bridge,
    resolveAuth: async () => ({ ok: false }),
    fetch: async () => new Response(),
    queueFactory: identityFactory,
  });
  const starting = controller.startSession(host.ctx);
  await controller.shutdown();
  releaseStart?.();
  await starting;
  assert.equal(editor.hosts.length, 0);
});

test("shutdown still stops settings when editor restoration throws", async () => {
  let stops = 0;
  const host = fakeHost();
  const settings: ControllerPorts["settings"] = {
    snapshot: () => ({ enabled: true, revision: 0 }),
    refresh: async () => ({ enabled: true, revision: 0 }),
    start: async () => {},
    stop: async () => { stops++; },
    onChange: () => () => {},
    readNow: () => ({ enabled: true, revision: 0 }),
    isWatching: () => true,
  };
  const fake = fakeEditorBridge();
  const controller = createController({
    settings,
    editor: {
      install(ctx, hooks) {
        const installed = fake.bridge.install(ctx, hooks);
        if (!installed) return undefined;
        return { host: installed.host, restore() { throw new Error("PRIVATE-RESTORE-FAULT"); } };
      },
    },
    resolveAuth: async () => ({ ok: false }),
    fetch: async () => new Response(),
    queueFactory: identityFactory,
  });
  await controller.startSession(host.ctx);
  await controller.shutdown();
  assert.equal(stops, 1);
});

test("controller gates, one-call latch, no-sink production block, and session integrity", async () => {
  for (const setting of [undefined, '{"enabled":false}', "invalid"]) {
    const fixture = await controllerFixture({ editor: false, setting });
    await fixture.turn();
    await fixture.controller.settled({}, fixture.host.ctx);
    assert.deepEqual(fixture.predictions, []); assert.equal(fixture.calls.length, 0);
    await fixture.controller.shutdown();
  }
  const enabledNoSink = await controllerFixture({ editor: false });
  await enabledNoSink.turn();
  assert.equal(enabledNoSink.calls.length, 0); assert.deepEqual(enabledNoSink.outcomes, []);
  await enabledNoSink.controller.shutdown();
  const fixture = await controllerFixture();
  await fixture.turn();
  assert.deepEqual(fixture.predictions, ["Please add a regression test."]);
  await fixture.controller.settled({}, fixture.host.ctx);
  assert.equal(fixture.calls.length, 1);
  await fixture.controller.shutdown();
  for (const mutate of [
    (f: Awaited<ReturnType<typeof controllerFixture>>) => { f.host.ctx.ui.getEditorText = () => " "; },
    (f: Awaited<ReturnType<typeof controllerFixture>>) => { f.host.state.idle = false; },
    (f: Awaited<ReturnType<typeof controllerFixture>>) => { Object.assign(f.host.ctx, { mode: "rpc" }); },
    (f: Awaited<ReturnType<typeof controllerFixture>>) => { f.host.state.model.id = "step-5-preview"; },
  ]) {
    const f = await controllerFixture(); mutate(f); await f.turn(); assert.equal(f.calls.length, 0); await f.controller.shutdown();
  }
  const eventFailure = await controllerFixture();
  eventFailure.controller.startRun(eventFailure.host.ctx);
  await eventFailure.controller.settled({ failure: "secret" }, eventFailure.host.ctx);
  assert.equal(eventFailure.calls.length, 0);
  await eventFailure.controller.shutdown();
});

test("latch consumes timeout and abstention", async () => {
  const timeout = await controllerFixture({ deadlineMs: 2, fetch: async () => new Promise<Response>(() => {}) });
  await timeout.turn(); assert.deepEqual(timeout.outcomes, ["timeout"]);
  await timeout.controller.settled({}, timeout.host.ctx); assert.equal(timeout.calls.length, 0);
  await timeout.controller.shutdown();
  const abstain = await controllerFixture({ response: { choices: [{ finish_reason: "stop", message: { role: "assistant", content: "NO_PREDICTION" } }], usage: { completion_tokens: 1 } } });
  await abstain.turn(); assert.deepEqual(abstain.outcomes, ["abstained"]);
  await abstain.controller.settled({}, abstain.host.ctx); assert.equal(abstain.calls.length, 1);
  await abstain.controller.shutdown();
});

test("duplicate settlement while the first call is pending cannot dispatch twice", async () => {
  let release: ((value: Response) => void) | undefined;
  let calls = 0;
  const fixture = await controllerFixture({ fetch: async () => { calls++; return new Promise<Response>((resolve) => { release = resolve; }); } });
  const first = fixture.turn();
  for (let i = 0; i < 100 && !release; i++) await new Promise((resolve) => setTimeout(resolve, 1));
  assert(release);
  await fixture.controller.settled({}, fixture.host.ctx);
  assert.equal(calls, 1);
  release(new Response(JSON.stringify(successEnvelope)));
  await first;
  assert.equal(calls, 1);
  assert.deepEqual(fixture.predictions, ["Please add a regression test."]);
  await fixture.controller.shutdown();
});

test("invalidation during the pre-dispatch settings refresh prevents dispatch", async () => {
  const fixture = await controllerFixture({ onFirstRefresh: () => fixture.controller.invalidate() });
  try {
    await fixture.turn();
    assert.equal(fixture.calls.length, 0);
    assert.deepEqual(fixture.predictions, []);
    assert.deepEqual(fixture.outcomes, ["stale"]);
  } finally { await fixture.controller.shutdown(); }
});

test("committed offers are controller-owned and can be claimed or dismissed once", async () => {
  const fixture = await controllerFixture();
  await fixture.turn();
  const host = fixture.editor.hosts[0];
  assert(host);
  const offer = host.offers.find((entry) => entry !== null);
  assert(offer);
  assert.equal(host.claim(offer.offerId), "Please add a regression test.");
  assert.equal(host.claim(offer.offerId), null);
  await fixture.controller.shutdown();

  const dismissed = await controllerFixture();
  await dismissed.turn();
  const dismissHost = dismissed.editor.hosts[0];
  assert(dismissHost);
  const dismissOffer = dismissHost.offers.find((entry) => entry !== null);
  assert(dismissOffer);
  dismissHost.dismiss(dismissOffer.offerId);
  assert.equal(dismissHost.isOfferCurrent(dismissOffer.offerId), false);
  await dismissed.controller.shutdown();
});

test("claiming an offer advances the draft epoch for the next offer", async () => {
  const fixture = await controllerFixture();
  await fixture.turn();
  const host = fixture.editor.hosts[0];
  assert(host);
  const first = host.offers.find((entry) => entry !== null);
  assert(first);
  assert.equal(host.claim(first.offerId), "Please add a regression test.");
  await fixture.turn();
  const second = host.offers.filter((entry) => entry !== null).at(-1);
  assert(second);
  assert.equal(second.draftEpoch, first.draftEpoch + 1);
  await fixture.controller.shutdown();
});

test("type-then-delete during fetch changes the draft epoch and prevents commit", async () => {
  let release: ((value: Response) => void) | undefined;
  const fixture = await controllerFixture({ fetch: async () => new Promise<Response>((resolve) => { release = resolve; }) });
  const pending = fixture.turn();
  for (let i = 0; i < 100 && !release; i++) await new Promise((resolve) => setTimeout(resolve, 1));
  assert(release);
  fixture.controller.draftChanged();
  fixture.controller.draftChanged();
  release(new Response(JSON.stringify(successEnvelope)));
  await pending;
  assert.deepEqual(fixture.predictions, []);
  assert.deepEqual(fixture.editor.hosts[0]?.offers.filter((entry) => entry !== null), []);
  await fixture.controller.shutdown();
});

test("turn_start retires the offer but preserves the active capture ledger", async () => {
  const fixture = await controllerFixture();
  fixture.controller.startRun(fixture.host.ctx);
  const firstBody = structuredClone(mainBody);
  fixture.controller.observeRequest(firstBody, fixture.host.ctx);
  void JSON.stringify(firstBody);
  const { assistant } = await import("./fake-host.ts");
  const first = { ...assistant("Working"), stopReason: "toolUse", content: [{ type: "text", text: "Working" }, { type: "toolCall", id: "tool-1", name: "read", arguments: {} }] };
  fixture.controller.messageStarted(first);
  fixture.controller.messageEnded(first);
  const firstId = fixture.host.persist(first, "entry-0");
  fixture.controller.usageRecorded(firstId, provenance("synthetic-session", null), fixture.host.ctx);

  fixture.controller.turnStarted();
  const finalBody = structuredClone(mainBody);
  finalBody.provider_extra = { final: true };
  fixture.controller.observeRequest(finalBody, fixture.host.ctx);
  void JSON.stringify(finalBody);
  const final = assistant("Done");
  fixture.controller.messageStarted(final);
  fixture.controller.messageEnded(final);
  const finalId = fixture.host.persist(final, "entry-1");
  fixture.controller.usageRecorded(finalId, provenance("synthetic-session", firstId), fixture.host.ctx);
  await fixture.controller.settled({}, fixture.host.ctx);
  assert.deepEqual(fixture.predictions, ["Please add a regression test."]);
  await fixture.controller.shutdown();
});

test("loss of active editor ownership prevents capture and dispatch", async () => {
  const fixture = await controllerFixture();
  fixture.editor.hosts[0]!.active = false;
  await fixture.turn();
  assert.equal(fixture.calls.length, 0);
  assert.deepEqual(fixture.predictions, []);
  await fixture.controller.shutdown();
});

test("loss of active editor ownership terminally retires a committed offer", async () => {
  const fixture = await controllerFixture();
  await fixture.turn();
  const host = fixture.editor.hosts[0];
  assert(host);
  const offer = host.offers.find((entry) => entry !== null);
  assert(offer);
  host.active = false;
  assert.equal(host.isOfferCurrent(offer.offerId), false);
  assert.equal(host.retired.includes(offer.offerId), true);
  assert.equal(host.offers.at(-1), null);
  await fixture.controller.shutdown();
});

test("a stale currency check terminally retires the offer before state can recover", async () => {
  const fixture = await controllerFixture();
  await fixture.turn();
  const host = fixture.editor.hosts[0];
  assert(host);
  const offer = host.offers.find((entry) => entry !== null);
  assert(offer);
  fixture.host.state.editor = "external write";
  assert.equal(host.isOfferCurrent(offer.offerId), false);
  assert.equal(host.retired.includes(offer.offerId), true);
  assert.equal(host.offers.at(-1), null);
  fixture.host.state.editor = "";
  assert.equal(host.isOfferCurrent(offer.offerId), false);
  await fixture.controller.shutdown();
});

test("watcher fallback disablement retires the offer and restores the editor", async () => {
  const fixture = await controllerFixture();
  await fixture.turn();
  const host = fixture.editor.hosts[0];
  assert(host);
  const offer = host.offers.find((entry) => entry !== null);
  assert(offer);
  await fixture.settings.stop();
  await writeFile(join(tempRoot, "reply-predictor.json"), '{"enabled":false}');
  fixture.editor.installs[0]!.hooks.reconcile();
  assert.equal(host.active, false);
  assert.equal(host.retired.includes(offer.offerId), true);
  assert.equal(host.offers.at(-1), null);
  assert.equal(host.isOfferCurrent(offer.offerId), false);
  await fixture.controller.shutdown();
});

test("session mutation APIs are never called and host faults become fixed outcomes", async () => {
  const fixture = await controllerFixture();
  const calls: Record<string, number> = {};
  for (const name of ["fork", "switchSession", "appendEntry", "sendMessage", "sendUserMessage", "compact", "executeTool", "startAgent"]) {
    calls[name] = 0;
    Object.assign(fixture.host.ctx, { [name]: () => { calls[name] = (calls[name] ?? 0) + 1; } });
  }
  await fixture.turn();
  assert.deepEqual(calls, { fork: 0, switchSession: 0, appendEntry: 0, sendMessage: 0, sendUserMessage: 0, compact: 0, executeTool: 0, startAgent: 0 });
  await fixture.controller.shutdown();
  const fault = await controllerFixture();
  fault.host.ctx.ui.getEditorText = () => { throw new Error("PRIVATE-HOST-FAULT"); };
  await fault.turn();
  assert.deepEqual(fault.outcomes, ["not_clean"]);
  assert.equal(fault.calls.length, 0);
  await fault.controller.shutdown();
});

test("lifecycle stale races never reach sink", async () => {
  for (const scenario of ["input", "model", "thinking", "branch", "session", "setting", "shutdown", "compaction"] as const) {
    let release: ((value: Response) => void) | undefined;
    const fixture = await controllerFixture({ fetch: async () => new Promise<Response>((resolve) => { release = resolve; }) });
    const pending = fixture.turn();
    for (let i = 0; i < 100 && !release; i++) await new Promise((resolve) => setTimeout(resolve, 1));
    assert(release);
    if (scenario === "input") fixture.host.state.editor = "typing";
    if (scenario === "model") Object.assign(fixture.host.ctx, { model: { ...fixture.host.ctx.model, id: "other" } });
    if (scenario === "thinking") Object.assign(fixture.host.ctx, { thinkingLevel: "high" });
    if (scenario === "branch") fixture.host.state.branch.push({ id: "other", type: "message" });
    if (scenario === "session") fixture.host.ctx.sessionManager.getSessionId = () => "other";
    if (scenario === "setting") { const { writeFile } = await import("node:fs/promises"); await writeFile(join(tempRoot, "reply-predictor.json"), '{"enabled":false}'); }
    if (scenario === "shutdown") void fixture.controller.shutdown();
    if (scenario === "compaction") fixture.controller.invalidate();
    release(new Response(JSON.stringify(successEnvelope)));
    await pending;
    assert.deepEqual(fixture.predictions, [], scenario);
    await fixture.controller.shutdown();
  }
});

test("content-free debug log enforces mode, rotation cap, and privacy", async () => {
  const dir = await tempDir();
  try {
    const file = join(dir, "reply-predictor.log");
    const log = createOutcomeLog(dir);
    log.write("http_error", { status: 500, durationMs: 3 });
    const text = readLogForTest(file);
    assert.equal(text.includes("http_error"), true);
    for (const marker of ["PRIVATE-PROMPT-MARKER", "PRIVATE-AUTH-MARKER", "PRIVATE-REPLY-MARKER", "prediction text", "session", "queue"]) assert.equal(text.includes(marker), false, marker);
    const { statSync } = await import("node:fs");
    assert.equal(statSync(file).mode & 0o777, 0o600);
    for (let i = 0; i < 90000; i++) log.write("http_error", { durationMs: i });
    const { existsSync } = await import("node:fs");
    assert.equal(existsSync(`${file}.3`), true);
    for (const path of [file, `${file}.1`, `${file}.2`, `${file}.3`]) assert.equal(statSync(path).size <= 1024 * 1024, true);
  } finally { await rm(dir, { recursive: true, force: true }); }
});
